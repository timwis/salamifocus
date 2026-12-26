import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';
import { after, before, beforeEach, describe, it } from 'node:test';
import { describeActor, OperationName, summariseEntry, Visibility, type OrganisationNode, type TagNode } from '@salamifocus/domain';
import { ImportRefused, importOmniFocus } from '../src/import/index.ts';
import { ExportProblem, readExport } from '../src/import/omnifocus-export.ts';
import { planImport } from '../src/import/plan.ts';
import type { LossKind } from '../src/import/report.ts';
import { wipe } from '../src/import/wipe.ts';
import { operationsFromCrud } from '../src/sync/crud.ts';
import { createSession } from '../src/auth/sessions.ts';
import { captureRequest, createHarness, owner, request, type Harness } from './harness.ts';

// Imports the fictional OmniFocus database that investigation/omnifocus exported, or changed copies of that export.

let h: Harness;
before(async () => {
  h = await createHarness();
});
after(() => h.close());
beforeEach(async () => {
  await h.sql`TRUNCATE folders, projects, tags, tasks, operations CASCADE`;
  await h.sql`INSERT INTO settings (id) VALUES ('00000000-0000-4000-8000-000000000001') ON CONFLICT DO NOTHING`;
  h.clock.set(new Date('2026-11-14T09:00:00.000Z'));
});

type Exported = Record<string, any>;

const fixture = readFileSync(new URL('../../investigation/omnifocus/fixtures/representative.json', import.meta.url), 'utf8');

/** The fictional export, with any changes made to it. */
function exported(change: (data: Exported, named: (name: string) => Exported) => void = () => {}): Exported {
  const data = JSON.parse(fixture) as Exported;
  change(data, (name) => {
    const found = [...data.folders, ...data.tags, ...data.tasks].find((item) => item.name === name);
    assert.ok(found, `The export should have something called ${name}.`);
    return found;
  });
  return data;
}

const load = async (data: unknown = exported()) => importOmniFocus(h.application, owner, await planImport(readExport(data)));

const sidebar = (nodes: OrganisationNode[]): unknown[] =>
  nodes.map((n) => (n.type === 'folder' ? { [n.name]: sidebar(n.children) } : [n.name, n.kind, n.status]));
const tagTree = (nodes: TagNode[]): unknown[] => nodes.map((n) => (n.children.length ? { [n.name]: tagTree(n.children) } : n.name));

function idIn(nodes: OrganisationNode[], name: string): string | undefined {
  for (const node of nodes) {
    const found = node.name === name ? node.id : node.type === 'folder' ? idIn(node.children, name) : undefined;
    if (found) return found;
  }
  return undefined;
}

/** What Projects shows for a folder or project, as an indented outline with what holds each task back. */
async function outline(name: string, visibility: Visibility = Visibility.remaining) {
  const id = idIn(await h.application.organisation(), name);
  assert.ok(id, `${name} should have been imported.`);
  return Object.fromEntries(
    (await h.application.projects([id], visibility)).map(({ project, tasks }) => [
      project.name,
      tasks.map((t) => `${'  '.repeat(t.depth - 1)}${t.title}${t.unavailable.length ? ` (${t.unavailable.join(', ')})` : ''}`),
    ]),
  );
}

async function taskCalled(title: string) {
  const [row] = await h.sql<{ id: string }[]>`SELECT id FROM tasks WHERE title = ${title}`;
  assert.ok(row, `${title} should have been imported.`);
  return (await h.application.task(row.id))!;
}

const everyRow = async () =>
  Object.fromEntries(
    await Promise.all(['folders', 'projects', 'tags', 'tasks', 'task_tags', 'captures', 'settings'].map(async (table) => [table, await h.sql`SELECT * FROM ${h.sql(table)} ORDER BY id`])),
  );

describe('importing from OmniFocus', () => {
  it('brings in folders, projects and single-action lists, nested and in order, with paused ones paused', async () => {
    await load();

    assert.deepEqual(sidebar(await h.application.organisation()), [
      {
        'Fictional workshop': [
          { 'Autumn exhibition': [['Build a model lighthouse', 'project', 'active']] },
          ['Workshop errands', 'single_actions', 'active'],
          ['Winter sculpture', 'project', 'paused'],
          ['Sequential demonstration', 'project', 'active'],
        ],
      },
    ]);
  });

  it('brings in the tag hierarchy, and each task with its nesting, tags, dates, flag, note and added date', async () => {
    await load();

    assert.deepEqual(tagTree(await h.application.tags()), [{ Context: ['Home studio'] }, 'Tools']);
    const windows = await taskCalled('Cut the paper windows');
    assert.equal(windows.parentId, (await taskCalled('Assemble the lantern')).id);
    assert.deepEqual(windows.tags.map((t) => t.path.join(' : ')), ['Context : Home studio', 'Tools']);
    assert.equal(windows.deferUntil, '2026-11-15T09:30:00.000Z');
    assert.equal(windows.dueAt, '2026-11-20T17:45:00.000Z');
    assert.equal(windows.flagged, true);
    assert.equal(windows.note, 'Fictional note.\nUse blue paper, not glass. Café ☕');
    assert.equal(windows.createdAt, '2026-11-13T13:56:51.632Z');
    assert.equal(windows.capture, null);
    assert.equal((await taskCalled('Assemble the lantern')).flagged, false);
  });

  it('shows in each perspective what OmniFocus would', async () => {
    await load();

    assert.deepEqual(await outline('Fictional workshop'), {
      'Build a model lighthouse': ['Assemble the lantern (blocked)', '  Cut the paper windows (deferred)', 'Choose a paint colour (date entered without time) (deferred)'],
      'Workshop errands': ['Check the studio smoke alarm', 'Oil the model gears'],
      'Winter sculpture': ['Choose a sculpture base (paused)'],
      'Sequential demonstration': ['Prime the panel', 'Paint the panel'],
    });
    assert.deepEqual(await outline('Winter sculpture', Visibility.available), { 'Winter sculpture': [] });

    const [context] = await h.application.tags();
    const tagged = async (visibility: Visibility) => (await h.application.tagged(context!.id, visibility)).map((g) => [g.tag.path.join(' : '), g.tasks.map((t) => t.title)]);
    assert.deepEqual(await tagged(Visibility.remaining), [['Context : Home studio', ['Cut the paper windows']]]);
    assert.deepEqual(await tagged(Visibility.available), []);

    assert.deepEqual(await h.application.flagged(), []);
    h.clock.set(new Date('2026-11-15T09:30:00.000Z'));
    assert.deepEqual((await h.application.flagged()).map((t) => t.title), ['Cut the paper windows']);
    assert.deepEqual((await tagged(Visibility.available)).length, 1);

    const forecast = await h.application.forecast('Europe/London');
    assert.deepEqual(
      forecast.map(({ id, due, deferred }) => [id, due.map((t) => t.title), deferred.map((t) => t.title)]),
      [
        ['today', [], ['Cut the paper windows']],
        ['2026-11-16', [], ['Choose a paint colour (date entered without time)']],
        ['2026-11-20', ['Cut the paper windows'], []],
        ['2026-11-21', ['Choose a paint colour (date entered without time)'], []],
        ['future', ['Check the studio smoke alarm'], []],
      ],
    );
  });

  it('puts the OmniFocus Inbox in the Inbox, keeping tasks nested there', async () => {
    await load(
      exported((data, named) => {
        const idea = named('Capture a fictional idea');
        const step = { ...structuredClone(idea), id: 'inboxStep', name: 'Find a pencil', parentTaskId: idea.id };
        idea.childIds = [step.id];
        data.tasks.push(step);
      }),
    );

    const inbox = (await h.application.inbox()).map((t) => t.title);
    assert.ok(inbox.includes('Capture a fictional idea') && inbox.includes('Find a pencil'));
    const idea = await taskCalled('Capture a fictional idea');
    assert.deepEqual([idea.projectId, idea.parentId, idea.unavailable], [null, null, ['blocked']]);
    assert.equal((await taskCalled('Find a pencil')).parentId, idea.id);
  });

  it('leaves out dropped tags, unless unfinished work or a tag still in use needs them', async () => {
    const { imported, dropped, losses } = await load(
      exported((data, named) => {
        const tag = (id: string, childIds: string[] = [], status = 'Dropped') => data.tags.push({ id, name: id, parentTagId: null, childIds, status });
        tag('Old');
        tag('Old group', ['Older']);
        tag('Older');
        tag('Group', ['Current']);
        tag('Current', [], 'Active');
        data.rootTagIds.push('Old', 'Old group', 'Group');
        named('Tools').status = 'Dropped';
        // Only on work that is finished with, or on a project, which has no tags here.
        named('Sketch the lighthouse').tagIds = ['Old'];
        named('Winter sculpture').tagIds = ['Older'];
      }),
    );

    assert.deepEqual(tagTree(await h.application.tags()), [{ Context: ['Home studio'] }, 'Tools', { Group: ['Current'] }]);
    assert.deepEqual([imported.tags, dropped.tags], [5, 3]);
    assert.deepEqual(losses.filter((loss) => loss.kind === 'tagDropped').map((loss) => loss.path), [['Tools'], ['Group']]);
    assert.equal(losses.find((loss) => loss.kind === 'projectTags')?.detail, 'Old group : Older');
  });

  it('gives a project its own dates, which its tasks inherit', async () => {
    await load(
      exported((_data, named) => {
        Object.assign(named('Sequential demonstration'), { deferDate: '2026-11-20T00:00:00.000Z', dueDate: '2026-12-01T17:00:00.000Z' });
      }),
    );

    const id = idIn(await h.application.organisation(), 'Sequential demonstration')!;
    const [shown] = await h.application.projects([id]);
    assert.equal(shown?.project.deferUntil, '2026-11-20T00:00:00.000Z');
    assert.equal(shown?.project.dueAt, '2026-12-01T17:00:00.000Z');
    const prime = await taskCalled('Prime the panel');
    assert.deepEqual([prime.deferUntil, prime.dueBy, prime.unavailable], [null, '2026-12-01T17:00:00.000Z', ['deferred']]);
  });

  it('leaves out completed and dropped work, with everything inside it, and counts it', async () => {
    const data = exported((data, named) => {
      const shelved = { ...structuredClone(named('Autumn exhibition')), id: 'shelved', name: 'Shelved', status: 'Dropped', childIds: ['shelvedProject'] };
      named('Fictional workshop').childIds.push(shelved.id);
      data.folders.push(shelved);
      const root = { ...structuredClone(named('Winter sculpture')), id: 'shelvedProject', name: 'Shelved project', projectId: 'shelvedProject', projectRootId: 'shelvedProject', childIds: [] };
      data.tasks.push(root);
      data.projects.push({ id: root.id, rootTaskId: root.id, name: root.name, parentFolderId: shelved.id, status: 'Active', singleActionList: false, sequential: false });
    });

    const { imported, completed, dropped } = await load(data);

    assert.deepEqual(imported, { folders: 2, projects: 3, singleActionLists: 1, tags: 3, tasks: 9, inboxTasks: 1 });
    assert.deepEqual(completed, { folders: 0, projects: 1, singleActionLists: 0, tasks: 2, tags: 0 });
    assert.deepEqual(dropped, { folders: 1, projects: 2, singleActionLists: 0, tasks: 2, tags: 0 });
    const everything = (await outline('Fictional workshop', Visibility.everything)) as Record<string, string[]>;
    assert.equal(Object.values(everything).flat().length, 8);
    assert.equal(Object.keys(everything).length, 4);
  });

  it('gives the same result every time it is run into an empty system, with the same ids', async () => {
    await load();
    const first = await everyRow();
    await h.sql`TRUNCATE folders, projects, tags, tasks, operations CASCADE`;
    await h.sql`INSERT INTO settings (id) VALUES ('00000000-0000-4000-8000-000000000001')`;
    h.clock.advance(86_400_000);

    await load();

    assert.deepEqual(await everyRow(), first);
  });

  it('refuses to import what has already been imported, changing nothing', async () => {
    await load();
    const imported = await everyRow();

    await assert.rejects(load(), ImportRefused);

    assert.deepEqual(await everyRow(), imported);
  });

  it('attributes what it imported to the import, once, inventing no earlier history', async () => {
    await load();

    const windows = await taskCalled('Cut the paper windows');
    for (const id of [windows.id, windows.projectId!, windows.tags[0]!.id]) {
      const history = await h.application.history(id);
      assert.deepEqual(history.map((entry) => [summariseEntry(id, entry), describeActor(entry), entry.performedAt]), [['Imported', 'From OmniFocus', '2026-11-14T09:00:00.000Z']]);
    }
  });

  it('cannot be performed through a client’s sync queue', () => {
    const metadata = JSON.stringify({ op_id: 'op', op: OperationName.importOmniFocus });
    const [submitted] = operationsFromCrud([{ op: 'PUT', table: 'tasks', id: crypto.randomUUID(), data: { title: 'Sneaked in' }, metadata }]);
    assert.equal(submitted?.invalid?.code, 'malformed_operation');
  });

  it('refuses a file it cannot read in full, saying what is wrong, before importing anything', async () => {
    const problems: [RegExp, unknown][] = [
      [/not an OmniFocus export/, 'nonsense'],
      [/not an OmniFocus export/, { format: 'something-else', version: 1 }],
      [/version 2/, exported((data) => (data.version = 2))],
      [/tasks\[0\]\.deferDate should be a time/, exported((data) => (data.tasks[0].deferDate = 'soon'))],
      [/projects\[0\]\.status should be/, exported((data) => (data.projects[0].status = 'Sleeping'))],
      [/refers to a tag that is not in it: missing/, exported((_data, named) => named('Cut the paper windows').tagIds.push('missing'))],
      [/Prime the panel/, exported((_data, named) => (named('Sequential demonstration').childIds = [named('Paint the panel').id]))],
      [
        /does not say where “Tools” is/,
        exported((data, named) => {
          data.rootTagIds = data.rootTagIds.filter((id: string) => id !== named('Tools').id);
          named('Winter sculpture').tagIds = [named('Tools').id];
        }),
      ],
      [/Paint the panel/, exported((_data, named) => named('Prime the panel').childIds.push(named('Paint the panel').id))],
    ];
    for (const [message, data] of problems) {
      await assert.rejects(load(data), (error) => error instanceof ExportProblem && message.test(error.message), String(message));
    }
    assert.deepEqual(await h.application.organisation(), []);
  });
});

describe('what an import from OmniFocus reports as lost or changed', () => {
  /** The items reported under a heading, by their own names, with what is said about each. */
  async function losses(data: Exported) {
    const found: Partial<Record<LossKind, [string, string | null][]>> = {};
    for (const { kind, path, detail } of (await load(data)).losses) (found[kind] ??= []).push([path.at(-1)!, detail]);
    return found;
  }

  it('lists every item in the fictional database that salamifocus cannot keep as it was', async () => {
    assert.deepEqual(await losses(exported()), {
      attachments: [['Cut the paper windows', 'sample.txt']],
      repeat: [
        ['Check the studio smoke alarm', 'FREQ=MONTHLY (Regularly, by DueDate)'],
        ['Oil the model gears', 'FREQ=MONTHLY (FromCompletion, by DeferDate)'],
      ],
      sequential: [['Sequential demonstration', null]],
      untagged: [
        ['Assemble the lantern', null],
        ['Choose a paint colour (date entered without time)', null],
        ['Check the studio smoke alarm', null],
        ['Oil the model gears', null],
        ['Choose a sculpture base', null],
        ['Prime the panel', null],
        ['Paint the panel', null],
      ],
    });
  });

  it('says where each item is', async () => {
    const { losses } = await load();
    assert.deepEqual(losses.find((loss) => loss.kind === 'attachments')?.path, ['Fictional workshop', 'Autumn exhibition', 'Build a model lighthouse', 'Assemble the lantern', 'Cut the paper windows']);
  });

  it('lists what a project held that projects here do not', async () => {
    const found = await losses(
      exported((_data, named) => {
        Object.assign(named('Winter sculpture'), {
          note: 'Ask about marble.\nOr plaster.',
          tagIds: [named('Home studio').id],
          flagged: true,
          effectiveFlagged: true,
          completedByChildren: true,
          estimatedMinutes: 90,
          plannedDate: '2026-12-01T09:00:00.000Z',
          attachments: [{ name: 'plan.pdf' }, { name: null }],
          repetitionRule: { ruleString: 'FREQ=YEARLY', scheduleType: 'Regularly', anchorDateKey: 'DueDate' },
        });
        named('Choose a sculpture base').effectiveFlagged = true;
      }),
    );

    const project = (detail: string | null) => [['Winter sculpture', detail]];
    assert.deepEqual(found.projectNote, project('Ask about marble.\nOr plaster.'));
    assert.deepEqual(found.projectTags, project('Context : Home studio'));
    assert.deepEqual(found.projectFlag, project(null));
    assert.deepEqual(found.completesItself, project(null));
    assert.deepEqual(found.estimate, project('90 minutes'));
    assert.deepEqual(found.plannedDate, project('1 Dec 2026, 09:00'));
    assert.deepEqual(found.attachments?.at(-1), ['Winter sculpture', 'plan.pdf, unnamed']);
    assert.deepEqual(found.repeat?.at(-1), ['Winter sculpture', 'FREQ=YEARLY (Regularly, by DueDate)']);
    assert.deepEqual(found.inheritedFlag, [['Choose a sculpture base', null]]);
    assert.equal((await taskCalled('Choose a sculpture base')).flagged, false);
  });

  it('lists tasks whose settings are not kept', async () => {
    const found = await losses(
      exported((_data, named) => {
        // Only matters for a task with others beneath it.
        for (const name of ['Assemble the lantern', 'Prime the panel']) Object.assign(named(name), { sequential: true, completedByChildren: true });
        Object.assign(named('Paint the panel'), { linkedFileURLs: ['file:///panel.svg'], estimatedMinutes: 1 });
        named('Capture a fictional idea').assignedContainerId = named('Winter sculpture').id;
        named('Prime the panel').added = null;
      }),
    );

    assert.deepEqual(found.sequential, [['Assemble the lantern', null], ['Sequential demonstration', null]]);
    assert.deepEqual(found.completesItself, [['Assemble the lantern', null]]);
    assert.deepEqual(found.links, [['Paint the panel', 'file:///panel.svg']]);
    assert.deepEqual(found.estimate, [['Paint the panel', '1 minute']]);
    assert.deepEqual(found.assigned, [['Capture a fictional idea', 'Winter sculpture']]);
    assert.deepEqual(found.noAddedDate, [['Prime the panel', null]]);
    assert.equal((await taskCalled('Prime the panel')).createdAt, '2026-11-13T14:06:36.974Z');
    assert.equal((await taskCalled('Capture a fictional idea')).projectId, null);
  });

  it('lists tags that were on hold or dropped, which are ordinary tags here', async () => {
    const found = await losses(
      exported((_data, named) => {
        named('Home studio').status = 'OnHold';
        named('Tools').status = 'Dropped';
      }),
    );

    assert.deepEqual(found.tagOnHold, [['Home studio', '1 task']]);
    assert.deepEqual(found.tagDropped, [['Tools', '1 task']]);
    assert.deepEqual(tagTree(await h.application.tags()), [{ Context: ['Home studio'] }, 'Tools']);
  });

  it('gives anything without a name one, and lists it', async () => {
    const data = exported((data, named) => {
      data.projects.find((p: Exported) => p.name === 'Workshop errands').name = ' ';
      for (const name of ['Autumn exhibition', 'Tools', 'Capture a fictional idea']) named(name).name = '';
    });

    const report = await load(data);

    assert.deepEqual(
      report.losses.filter((loss) => loss.kind === 'noName').map((loss) => loss.path),
      [['Fictional workshop', 'Untitled'], ['Fictional workshop', 'Untitled'], ['Inbox', 'Untitled'], ['Untitled']],
    );
    assert.ok((await h.application.inbox()).some((t) => t.title === 'Untitled'));
  });

  it('says nothing about completed and dropped items, which are only counted', async () => {
    const found = await losses(exported((_data, named) => (named('Pack spare paper').attachments = [{ name: 'receipt.pdf' }])));
    assert.deepEqual(found.attachments, [['Cut the paper windows', 'sample.txt']]);
  });

  it('keeps the report with the import, and lists what no export holds', async () => {
    const report = await load();

    const [row] = await h.sql<{ id: string }[]>`SELECT id FROM operations WHERE name = ${OperationName.importOmniFocus}`;
    assert.deepEqual((await h.application.operation(row!.id))?.submitted, report);
    assert.ok(report.limitations.some((line) => line.includes('Custom perspectives')));
    assert.ok(report.limitations.some((line) => line.includes('Europe/London')));
  });
});

describe('wiping', () => {
  it('deletes everything but who is signed in, leaving the system as it was when new', async () => {
    const perform = async (name: OperationName, args: Record<string, unknown>) => assert.equal((await h.application.execute(request(name, args))).outcome, 'applied', name);
    const [folderId, tagId, captureId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await load();
    await perform(OperationName.createFolder, { folderId, name: 'Personal', position: 'a0' });
    await perform(OperationName.designateFolder, { scope: 'personal', folderId });
    await perform(OperationName.designateFolder, { scope: 'work', folderId });
    await perform(OperationName.createTag, { tagId, name: 'People', position: 'a0' });
    await perform(OperationName.designatePeopleTag, { tagId });
    await perform(OperationName.captureVoice, { taskId: crypto.randomUUID(), captureId, title: 'Voice capture', recordingType: 'audio/aac' });
    await perform(OperationName.receiveRecording, { captureId, size: 1000, sha256: 'a'.repeat(64) });
    await perform(OperationName.transcribeRecording, { captureId, text: 'Buy paint' });
    await createSession(h.sql, 'web', h.clock.now());
    const { id: taskId, title } = await taskCalled('Prime the panel');
    await perform(OperationName.renameTask, { taskId, title: 'Prime both sides' });
    await h.application.execute({ ...request(OperationName.renameTask, { taskId, title: 'Prime it twice' }), seen: { [taskId]: { title } } });
    const tables = await h.sql<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name != 'schema_migrations'`;
    const emptyTables = async () => {
      const empty = [];
      for (const { name } of tables) if ((await h.sql`SELECT 1 FROM ${h.sql(name)} LIMIT 1`).length === 0) empty.push(name);
      return empty;
    };
    assert.deepEqual(await emptyTables(), [], 'Put something in every table above, so that this shows whether wiping empties it.');

    assert.deepEqual(await h.sql.begin(wipe), { tasks: 10, captures: 1 });

    const empty = await emptyTables();
    assert.deepEqual(tables.map(({ name }) => name).filter((name) => !empty.includes(name)).sort(), ['sessions', 'settings']);
    assert.deepEqual(await h.application.settings(), { folders: { personal: null, work: null }, peopleTagId: null });
  });
});

describe('the import-omnifocus command', () => {
  async function run(input: string, ...options: string[]) {
    const command = spawn(process.execPath, [new URL('../src/cli/import-omnifocus.ts', import.meta.url).pathname, ...options], { env: { ...process.env, DATABASE_URL: h.databaseUrl } });
    command.stdin.end(input);
    const [output, errors, code] = await Promise.all([text(command.stdout), text(command.stderr), new Promise((resolve) => command.once('close', resolve))]);
    return { output, errors, code };
  }

  it('imports the export it is given and prints the report', async () => {
    const { output, errors, code } = await run(fixture);

    assert.deepEqual([errors, code], ['', 0]);
    assert.match(output, /Imported\n  2 folders\n  3 projects\n  1 single-action list\n  9 tasks\n  3 tags\n  1 of the tasks from the OmniFocus Inbox/);
    assert.match(output, /Left out, as completed\n  1 project\n  2 tasks/);
    assert.match(output, /Left out, as dropped\n  1 project\n  2 tasks/);
    assert.match(output, /\nSequential in OmniFocus.* \(1\)\n  Fictional workshop : Sequential demonstration\n/);
    assert.match(output, / : Cut the paper windows: sample\.txt\n/);
    assert.match(output, /\nTrue of the whole import\n  No original-edit history/);
    assert.equal((await taskCalled('Cut the paper windows')).flagged, true);
  });

  it('prints a project’s note in full, so it can be kept by hand', async () => {
    const { output } = await run(JSON.stringify(exported((_data, named) => (named('Winter sculpture').note = 'Ask about marble.\nOr plaster.\n'))));
    assert.match(output, /\n  Fictional workshop : Winter sculpture:\n    Ask about marble\.\n    Or plaster\.\n/);
  });

  it('says why it imported nothing', async () => {
    assert.deepEqual(await run('{'), { output: '', errors: 'Nothing was imported. This is not an OmniFocus export made by export.js.\n', code: 1 });
    await run(fixture);
    const again = await run(fixture);
    assert.equal(again.code, 1);
    assert.match(again.errors, /^Nothing was imported\. This OmniFocus database has already been imported/);
  });

  it('starts again from nothing with --wipe, but not for a file it cannot import', async () => {
    await run(fixture);
    const capture = captureRequest('paint??');
    await h.application.execute(capture);

    const unreadable = await run('{', '--wipe');
    assert.equal(unreadable.code, 1);
    assert.notEqual(await h.application.task(capture.taskId), null);

    const { output, errors, code } = await run(fixture, '--wipe');
    assert.deepEqual([errors, code], ['', 0]);
    assert.match(output, /^Deleted everything there was \(tasks: 10, of which captured in salamifocus: 1\)\.\n\nImported from/);
    assert.equal(await h.application.task(capture.taskId), null);
    const windows = await taskCalled('Cut the paper windows');
    assert.equal((await h.application.history(windows.id)).length, 1);
  });

  it('deletes nothing with --wipe when the import then fails', async () => {
    await run(fixture);
    const capture = captureRequest('paint??');
    await h.application.execute(capture);
    const due = (dueDate: string) => JSON.stringify(exported((_data, named) => (named('Cut the paper windows').dueDate = dueDate)));

    const refused = await run(due('+010000-01-01T00:00:00.000Z'), '--wipe');
    assert.deepEqual([refused.output, refused.code], ['', 1]);
    assert.match(refused.errors, /^Nothing was deleted or imported\. /);
    assert.notEqual(await h.application.task(capture.taskId), null);

    // Postgres has no year 0, so this fails as the tasks are being created.
    const failed = await run(due('0000-01-01T00:00:00.000Z'), '--wipe');
    assert.deepEqual([failed.output, failed.code], ['', 1]);
    assert.notEqual(await h.application.task(capture.taskId), null);
    assert.equal((await h.application.history((await taskCalled('Cut the paper windows')).id)).length, 1);
  });

  it('refuses an option it does not know, changing nothing', async () => {
    const { errors, code } = await run(fixture, '--wype');
    assert.deepEqual([errors, code], ['Usage: import-omnifocus [--wipe] < export.json\n', 1]);
    assert.deepEqual(await h.application.organisation(), []);
  });
});
