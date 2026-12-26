import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { describeConflict, describeMoment, itemsIn, operationMetadata, OperationName, summariseEntry, type Conflict } from '@salamifocus/domain';
import { createHarness, createHttpHarness, request, type Harness } from './harness.ts';

// What happens when two devices, or a device and something using the application directly, change things without
// having seen each other's changes. Devices upload as a PowerSync client does: what they changed, and what their
// copy held before.

let h: Harness;
let api: Awaited<ReturnType<typeof createHttpHarness>>;
let phone: Device;
let desktop: Device;
before(async () => {
  h = await createHarness();
  api = await createHttpHarness(h);
  phone = await signIn('android');
  desktop = await signIn('web');
});
after(() => h.close());

type Values = Record<string, unknown>;
type Entry = { op: 'PUT' | 'PATCH' | 'DELETE'; table: string; id: string; data?: Values; old?: Values };

const today = (time: string) => new Date(`2026-11-13T${time}:00.000Z`);
/** A time of day as conflicts give it, in whatever time zone the tests run in. */
const on = (time: string) => describeMoment(today(time), h.clock.now());

async function signIn(client: string) {
  const token = await api.signIn(client);
  /** Uploads one operation, made at a time of day that can be long before it arrives. */
  return async (name: OperationName, entries: Entry[], { at = '08:00', beneath }: { at?: string; beneath?: string[] } = {}) => {
    const metadata = JSON.stringify({ ...JSON.parse(operationMetadata(name, crypto.randomUUID(), today(at))), beneath });
    const response = await api.request('/api/sync/upload', { body: { entries: entries.map((entry) => ({ ...entry, metadata })) }, token });
    assert.equal(response.status, 200);
    const [result] = ((await response.json()) as { results: { outcome: string; code?: string }[] }).results;
    return result!.code ?? result!.outcome;
  };
}
type Device = Awaited<ReturnType<typeof signIn>>;

const patch = (table: string, id: string, data: Values, old: Values): Entry[] => [{ op: 'PATCH', table, id, data, old }];

/** Through the application directly, as the API will. */
async function perform(name: OperationName, args: Values) {
  const result = await h.application.execute(request(name, args));
  assert.equal(result.outcome, 'applied', JSON.stringify(result));
}

async function project(name = 'Redecorate', folderId: string | null = null) {
  const projectId = crypto.randomUUID();
  await perform(OperationName.createProject, { projectId, name, kind: 'project', folderId, position: 'a0' });
  return projectId;
}

async function task(title: string, { projectId = null, parentId = null, position = 'a0' }: { projectId?: string | null; parentId?: string | null; position?: string } = {}) {
  const taskId = crypto.randomUUID();
  await perform(OperationName.createTask, { taskId, projectId, parentId, title, position: projectId ? position : null });
  return taskId;
}

const about = async (...ids: string[]) => (await h.application.conflicts()).filter((conflict) => ids.includes(conflict.entityId));

/** A conflict as the desktop words it. */
async function worded(conflict: Conflict) {
  const names: Record<string, string> = {};
  for (const id of itemsIn(conflict)) {
    for (const table of ['projects', 'folders', 'tags']) for (const { name } of await h.sql`SELECT name FROM ${h.sql(table)} WHERE id = ${id}`) names[id] = name;
    for (const { title } of await h.sql`SELECT title FROM tasks WHERE id = ${id}`) names[id] = title;
  }
  return describeConflict(conflict, names, h.clock.now());
}

describe('two devices changing the same task', () => {
  it('keeps both changes when they are to different fields, with nothing to resolve', async () => {
    const taskId = await task('Buy paint');

    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint', note: null }));
    await desktop(OperationName.editTaskNote, patch('tasks', taskId, { note: 'Two tins' }, { title: 'Buy paint', note: '' }));

    const saved = await h.application.task(taskId);
    assert.deepEqual([saved?.title, saved?.note], ['Buy blue paint', 'Two tins']);
    assert.deepEqual(await about(taskId), []);
  });

  it('keeps the change that arrives last when they are to the same field, and lists the one it replaced', async () => {
    const taskId = await task('Buy paint');

    await desktop(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy white paint' }, { title: 'Buy paint' }), { at: '08:30' });
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint' }), { at: '07:15' });

    assert.equal((await h.application.task(taskId))?.title, 'Buy blue paint');
    const [conflict, ...others] = await about(taskId);
    assert.equal(others.length, 0);
    assert.equal(conflict?.kind, 'overwritten');
    assert.deepEqual(await worded(conflict!), {
      name: 'Buy blue paint',
      message: `Changed in two places. The change made on the phone (${on('07:15')}) replaced the one made on the desktop (${on('08:30')}).`,
      details: [{ label: 'Title', before: 'Buy white paint', after: 'Buy blue paint' }],
    });
    // Both are in its history.
    const titles = (await h.application.history(taskId)).map((entry) => entry.changes[0]?.after?.title);
    assert.deepEqual(titles, ['Buy paint', 'Buy white paint', 'Buy blue paint']);
  });

  it('does the same against a change made through the application directly', async () => {
    const taskId = await task('Book the van');
    await perform(OperationName.setTaskDue, { taskId, dueAt: '2026-11-20T17:00:00.000Z' });

    await desktop(OperationName.setTaskDue, patch('tasks', taskId, { due_at: '2026-11-27T17:00:00.000Z' }, { due_at: null }));

    const [conflict] = await about(taskId);
    assert.deepEqual(conflict?.details.changes[0]?.before, { due_at: '2026-11-20T17:00:00.000Z' });
    assert.equal(conflict?.details.other?.source, 'test');
  });

  it('sees no conflict in the same change made twice, or in several made offline one after another', async () => {
    const taskId = await task('Buy paint');
    await desktop(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint' }));

    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint' }));
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy navy paint' }, { title: 'Buy blue paint' }));
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy teal paint' }, { title: 'Buy navy paint' }));

    assert.equal((await h.application.task(taskId))?.title, 'Buy teal paint');
    assert.deepEqual(await about(taskId), []);
  });

  it('lists what several changes made offline replaced once', async () => {
    const taskId = await task('Buy paint');
    await desktop(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy white paint' }, { title: 'Buy paint' }));

    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint' }));
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy navy paint' }, { title: 'Buy blue paint' }));

    assert.deepEqual((await about(taskId)).map((c) => c.details.changes[0]?.before), [{ title: 'Buy white paint' }]);
  });

  it('compares values as the server keeps them, however the device stores them', async () => {
    const taskId = await task('Buy paint');
    await perform(OperationName.deferTask, { taskId, deferUntil: '2026-11-20T00:00:00.000Z' });
    await perform(OperationName.renameTask, { taskId, title: 'Buy blue paint' });

    await phone(OperationName.deferTask, patch('tasks', taskId, { defer_until: '2026-11-27T00:00:00.000Z' }, { defer_until: '2026-11-20 00:00:00Z' }));
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy navy paint' }, { title: ' Buy blue paint ' }));
    await phone(OperationName.editTaskNote, patch('tasks', taskId, { note: 'Two tins' }, { note: null }));
    await phone(OperationName.flagTask, patch('tasks', taskId, { flagged: 1 }, { flagged: null }));

    assert.deepEqual(await about(taskId), []);
  });

  it('does not count a transcript that became the title as a change of the user’s', async () => {
    const [taskId, captureId] = [crypto.randomUUID(), crypto.randomUUID()];
    await perform(OperationName.captureVoice, { taskId, captureId, title: 'Voice capture', recordingType: 'audio/aac' });
    await perform(OperationName.receiveRecording, { captureId, size: 1000, sha256: 'a'.repeat(64) });
    await perform(OperationName.transcribeRecording, { captureId, text: 'Buy paint' });

    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Paint' }, { title: 'Voice capture' }));

    assert.equal((await h.application.task(taskId))?.title, 'Paint');
    assert.deepEqual(await about(taskId), []);
  });

  it('lists a move to one project that replaced a move to another', async () => {
    const [house, garden, shed] = [await project('House'), await project('Garden'), await project('Shed')];
    const taskId = await task('Buy paint', { projectId: house });
    await desktop(OperationName.moveTask, patch('tasks', taskId, { project_id: garden, position: 'a1' }, { project_id: house, parent_id: null, position: 'a0' }));

    await phone(OperationName.moveTask, patch('tasks', taskId, { project_id: shed, position: 'a3' }, { project_id: house, parent_id: null, position: 'a0' }));

    assert.equal((await h.application.task(taskId))?.projectId, shed);
    const [conflict] = await about(taskId);
    assert.deepEqual((await worded(conflict!)).details, [{ label: 'Project', before: 'Garden', after: 'Shed' }]);
  });

  it('says nothing about siblings put in a different order on each', async () => {
    const projectId = await project();
    const taskId = await task('Buy paint', { projectId });
    await desktop(OperationName.reorderTask, patch('tasks', taskId, { position: 'a5' }, { position: 'a0' }));

    await phone(OperationName.reorderTask, patch('tasks', taskId, { position: 'a7' }, { position: 'a0' }));

    assert.deepEqual(await about(taskId), []);
  });
});

describe('two devices changing the same project, folder, tag or setting', () => {
  it('lists the change that was replaced', async () => {
    const projectId = await project('House');
    const [folderId, tagId] = [crypto.randomUUID(), crypto.randomUUID()];
    await perform(OperationName.createFolder, { folderId, name: 'Home', position: 'a0' });
    await perform(OperationName.createTag, { tagId, name: 'Shops', position: 'a0' });
    for (const [table, id, op, was] of [
      ['projects', projectId, OperationName.renameProject, 'House'],
      ['folders', folderId, OperationName.renameFolder, 'Home'],
      ['tags', tagId, OperationName.renameTag, 'Shops'],
    ] as const) {
      await desktop(op, patch(table, id, { name: 'From the desktop' }, { name: was }));
      await phone(op, patch(table, id, { name: 'From the phone' }, { name: was }));

      const [conflict] = await about(id);
      assert.deepEqual(conflict?.details.changes[0]?.before, { name: 'From the desktop' });
    }
  });

  it('names the setting that was replaced', async () => {
    const settingsId = '00000000-0000-4000-8000-000000000001';
    const [home, flat] = [crypto.randomUUID(), crypto.randomUUID()];
    await perform(OperationName.createFolder, { folderId: home, name: 'Home', position: 'a0' });
    await perform(OperationName.createFolder, { folderId: flat, name: 'Flat', position: 'a1' });
    await desktop(OperationName.designateFolder, patch('settings', settingsId, { personal_folder_id: home }, { personal_folder_id: null }));
    await phone(OperationName.designateFolder, patch('settings', settingsId, { personal_folder_id: flat }, { personal_folder_id: null }));

    const [conflict] = await about(settingsId);

    const { name, details } = await worded(conflict!);
    assert.deepEqual([name, details], ['Settings', [{ label: 'Actionable — Personal', before: 'Home', after: 'Flat' }]]);
  });
});

describe('moves that would form a loop', () => {
  const nest = (device: Device, taskId: string, parentId: string, at?: string) =>
    device(OperationName.nestTask, patch('tasks', taskId, { parent_id: parentId, position: 'a0' }, { parent_id: null, position: 'a0' }), { at });

  it('refuses the second of two tasks each put beneath the other, and lists it', async () => {
    const projectId = await project();
    const [sand, paint] = [await task('Sand the walls', { projectId }), await task('Paint the walls', { projectId, position: 'a1' })];

    assert.equal(await nest(desktop, sand, paint), 'applied');
    assert.equal(await nest(phone, paint, sand, '07:15'), 'would_nest_in_itself');

    const [outline] = await h.application.projects([projectId]);
    assert.deepEqual(outline?.tasks.map((t) => [t.title, t.depth]), [['Paint the walls', 1], ['Sand the walls', 2]]);
    assert.deepEqual(await about(sand), []);
    const [conflict, ...others] = await about(paint);
    assert.equal(others.length, 0);
    assert.deepEqual(await worded(conflict!), {
      name: 'Paint the walls',
      message: `Moved on the phone (${on('07:15')}), but that could not be done. A task cannot go beneath itself or one of its own prerequisites.`,
      details: [{ label: 'Beneath', before: 'none', after: 'Sand the walls' }],
    });
  });

  it('refuses one of any that arrive at the same moment, however long the loop', async () => {
    const projectId = await project();
    const ids = [await task('Sand', { projectId }), await task('Prime', { projectId }), await task('Paint', { projectId })];

    const results = await Promise.all(ids.map((id, i) => nest(i % 2 === 0 ? phone : desktop, id, ids[(i + 1) % ids.length]!)));

    assert.deepEqual(results.sort(), ['applied', 'applied', 'would_nest_in_itself']);
    assert.deepEqual((await h.application.projects([projectId]))[0]?.tasks.map((t) => t.depth), [1, 2, 3]);
    assert.equal((await about(...ids)).length, 1);
  });

  it('does the same for folders and tags', async () => {
    for (const [table, create, move, key] of [
      ['folders', OperationName.createFolder, OperationName.moveFolder, 'folderId'],
      ['tags', OperationName.createTag, OperationName.moveTag, 'tagId'],
    ] as const) {
      const [one, two] = [crypto.randomUUID(), crypto.randomUUID()];
      for (const id of [one, two]) await perform(create, { [key]: id, name: 'Home', position: 'a0' });

      assert.equal(await desktop(move, patch(table, one, { parent_id: two }, { parent_id: null })), 'applied');
      assert.equal(await phone(move, patch(table, two, { parent_id: one }, { parent_id: null })), 'would_nest_in_itself');

      assert.deepEqual((await about(one, two)).map((c) => [c.kind, c.entityId]), [['refused', two]]);
    }
  });
});

describe('a refused change', () => {
  it('is listed once, however many times it is sent', async () => {
    const [projectId, elsewhere] = [await project(), await project('Garden')];
    const taskId = await task('Buy paint', { projectId });
    await perform(OperationName.dropProject, { projectId: elsewhere });
    const metadata = operationMetadata(OperationName.moveTask);
    const entries = patch('tasks', taskId, { project_id: elsewhere, position: 'a0' }, { project_id: projectId, parent_id: null, position: 'a0' });
    const token = await api.signIn('android');

    for (const _ of [1, 2]) await api.request('/api/sync/upload', { body: { entries: entries.map((entry) => ({ ...entry, metadata })) }, token });

    const [conflict, ...others] = await about(taskId);
    assert.equal(others.length, 0);
    assert.deepEqual((await worded(conflict!)).details, [{ label: 'Project', before: 'Redecorate', after: 'Garden' }]);
    assert.equal((await h.application.task(taskId))?.projectId, projectId);
  });

  it('is not listed when whoever asked for it is waiting for the answer, or when it makes no sense', async () => {
    const earlier = (await h.application.conflicts()).length;
    const taskId = await task('Buy paint');

    assert.equal((await h.application.execute(request(OperationName.renameTask, { taskId, title: ' ' }))).outcome, 'rejected');
    assert.equal(await phone(OperationName.renameTask, [{ op: 'PATCH', table: 'nonsense', id: 'nonsense', data: { title: 'x' } }]), 'malformed_operation');

    assert.equal((await h.application.conflicts()).length, earlier);
  });
});

/** Uploads the ending of a task or project with what the device showed going along with it. */
const alongside = (table: 'tasks' | 'projects', id: string, column: string, beneath: string[] = []): Entry[] =>
  [[table, id] as const, ...beneath.map((taskId) => ['tasks', taskId] as const)].map(([t, i]) => ({ op: 'PATCH', table: t, id: i, data: { [column]: '2026-11-13T07:15:00.000Z' }, old: { [column]: null } }));

const added = (taskId: string, data: Values): Entry[] => [{ op: 'PUT', table: 'tasks', id: taskId, data: { created_at: '2026-11-13T08:30:00.000Z', position: 'a5', ...data } }];
const outline = async (projectId: string) => ((await h.application.projects([projectId], 'everything'))[0]?.tasks ?? []).map((t) => `${'  '.repeat(t.depth - 1)}${t.title}`);
const isOpen = async (taskId: string) => {
  const [row] = await h.sql`SELECT completed_at, dropped_at, deleted_at FROM tasks WHERE id = ${taskId}`;
  return Object.values(row!).every((value) => value === null);
};

describe('adding to something finished or deleted elsewhere', () => {
  for (const [became, name, column] of [
    ['deleted', OperationName.deleteTask, 'deleted_at'],
    ['completed', OperationName.completeTask, 'completed_at'],
    ['dropped', OperationName.dropTask, 'dropped_at'],
  ] as const) {
    it(`puts a task beside one that was ${became}, and lists it`, async () => {
      const projectId = await project();
      const sand = await task('Sand the walls', { projectId });
      await task('Paint the walls', { projectId, position: 'a1' });
      const taskId = crypto.randomUUID();

      assert.equal(await phone(name, alongside('tasks', sand, column), { at: '07:15', beneath: [] }), 'applied');
      assert.equal(await desktop(OperationName.createTask, added(taskId, { title: 'Buy sandpaper', project_id: projectId, parent_id: sand }), { at: '08:30' }), 'applied');

      const expected = became === 'deleted' ? ['Buy sandpaper', 'Paint the walls'] : ['Sand the walls', 'Buy sandpaper', 'Paint the walls'];
      assert.deepEqual(await outline(projectId), expected);
      assert.equal(await isOpen(taskId), true);
      const [conflict, ...others] = await about(taskId);
      assert.equal(others.length, 0);
      assert.deepEqual(await worded(conflict!), {
        name: 'Buy sandpaper',
        message: `Put in “Sand the walls” on the desktop (${on('08:30')}), which was ${became} on the phone (${on('07:15')}). It was moved out so that it is not lost.`,
        details: [{ label: 'Beneath', before: 'Sand the walls', after: 'none' }],
      });
    });
  }

  it('goes up to the nearest task still to do', async () => {
    const projectId = await project();
    const walls = await task('Do the walls', { projectId });
    const sand = await task('Sand', { projectId, parentId: walls });
    const buy = await task('Buy sandpaper', { projectId, parentId: sand });
    const taskId = crypto.randomUUID();
    await phone(OperationName.deleteTask, alongside('tasks', sand, 'deleted_at', [buy]));

    await desktop(OperationName.createTask, added(taskId, { title: 'Choose a grit', project_id: projectId, parent_id: buy }));

    assert.deepEqual(await outline(projectId), ['Do the walls', '  Choose a grit']);
    assert.equal((await about(taskId)).length, 1);
  });

  it('puts a task from a project that has gone in the Inbox, with its tags', async () => {
    for (const [name, column] of [
      [OperationName.deleteProject, 'deleted_at'],
      [OperationName.completeProject, 'completed_at'],
      [OperationName.dropProject, 'dropped_at'],
    ] as const) {
      const [projectId, tagId, taskId, taskTagId] = [await project(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      await perform(OperationName.createTag, { tagId, name: 'Errands', parentId: null, position: 'a0' });
      await phone(name, alongside('projects', projectId, column), { beneath: [] });

      const link: Entry = { op: 'PUT', table: 'task_tags', id: taskTagId, data: { task_id: taskId, tag_id: tagId } };
      assert.equal(await desktop(OperationName.createTask, [...added(taskId, { title: 'Buy paint', project_id: projectId }), link]), 'applied');

      const inbox = (await h.application.inbox()).find((t) => t.id === taskId);
      assert.equal(inbox?.title, 'Buy paint');
      assert.equal((await h.sql`SELECT 1 FROM task_tags WHERE task_id = ${taskId}`).length, 1);
      const [conflict] = await about(taskId);
      assert.match((await worded(conflict!)).message, /It was moved to the Inbox so that it is not lost\.$/);
    }
  });

  it('follows a task that has moved to another project, with nothing to resolve', async () => {
    const [projectId, garden] = [await project(), await project('Garden')];
    const shed = await task('Paint the shed', { projectId });
    await phone(OperationName.moveTask, patch('tasks', shed, { project_id: garden, position: 'a0' }, { project_id: projectId, parent_id: null, position: 'a0' }));

    const taskId = crypto.randomUUID();
    await desktop(OperationName.createTask, added(taskId, { title: 'Buy wood paint', project_id: projectId, parent_id: shed }));

    assert.deepEqual(await outline(garden), ['Paint the shed', '  Buy wood paint']);
    assert.deepEqual(await about(taskId), []);
  });

  it('does the same for what goes in folders and beneath tags', async () => {
    for (const [table, create, remove, idKey, column] of [
      ['folders', OperationName.createFolder, OperationName.deleteFolder, 'folderId', 'parent_id'],
      ['projects', OperationName.createProject, OperationName.deleteFolder, 'folderId', 'folder_id'],
      ['tags', OperationName.createTag, OperationName.deleteTag, 'tagId', 'parent_id'],
    ] as const) {
      const [top, gone, id] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      const make = table === 'projects' ? OperationName.createFolder : create;
      await perform(make, { [idKey]: top, name: 'Home', parentId: null, position: 'a0' });
      await perform(make, { [idKey]: gone, name: 'House', parentId: top, position: 'a0' });
      await perform(remove, { [idKey]: gone });

      const kind = table === 'projects' ? { kind: 'project' } : {};
      assert.equal(await desktop(create, [{ op: 'PUT', table, id, data: { name: 'Kitchen', position: 'a0', [column]: gone, ...kind } }]), 'applied');

      const [row] = await h.sql`SELECT ${h.sql(column)} AS above FROM ${h.sql(table)} WHERE id = ${id}`;
      assert.equal(row?.above, top);
      assert.deepEqual((await about(id)).map((c) => c.kind), ['relocated']);
    }
  });

  it('is still refused when whoever asked for it is waiting for the answer', async () => {
    const projectId = await project();
    await perform(OperationName.completeProject, { projectId });

    const result = await h.application.execute(request(OperationName.createTask, { taskId: crypto.randomUUID(), projectId, title: 'Buy paint', position: 'a0' }));

    assert.equal(result.outcome === 'rejected' && result.code, 'project_completed');
  });
});

describe('finishing or deleting something that has been added to elsewhere', () => {
  for (const [became, name, column] of [
    ['deleted', OperationName.deleteTask, 'deleted_at'],
    ['completed', OperationName.completeTask, 'completed_at'],
    ['dropped', OperationName.dropTask, 'dropped_at'],
  ] as const) {
    it(`keeps what the device had not seen when a task is ${became}`, async () => {
      const projectId = await project();
      const walls = await task('Do the walls', { projectId });
      const sand = await task('Sand', { projectId, parentId: walls });
      const after = await task('Move in', { projectId, position: 'a1' });
      // Added on the desktop, one with something beneath it, while the phone was offline.
      const [paint, buy, tidy] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
      await desktop(OperationName.createTask, added(paint, { title: 'Paint', project_id: projectId, parent_id: walls, position: 'a1' }), { at: '08:30' });
      await desktop(OperationName.createTask, added(buy, { title: 'Buy paint', project_id: projectId, parent_id: paint }), { at: '08:30' });
      await desktop(OperationName.createTask, added(tidy, { title: 'Tidy up', project_id: projectId, parent_id: walls, position: 'a2' }), { at: '08:30' });

      const beneath = name === OperationName.dropTask ? [] : [sand];
      assert.equal(await phone(name, alongside('tasks', walls, column, beneath), { at: '07:15', beneath: [sand] }), 'applied');

      assert.deepEqual((await outline(projectId)).filter((title) => !/walls|Sand/.test(title)), ['Paint', '  Buy paint', 'Tidy up', 'Move in']);
      assert.deepEqual(await Promise.all([paint, buy, tidy, after].map(isOpen)), [true, true, true, true]);
      assert.equal(await isOpen(walls), false);
      assert.deepEqual((await about(paint, buy, tidy, sand, walls)).map((c) => c.entityId).sort(), [paint, tidy].sort());
      assert.deepEqual(await worded((await about(paint))[0]!), {
        name: 'Paint',
        message: `Put in “Do the walls” on the desktop (${on('08:30')}), which was ${became} on the phone (${on('07:15')}). It was moved out so that it is not lost.`,
        details: [{ label: 'Beneath', before: 'Do the walls', after: 'none' }],
      });
      const history = await h.application.history(paint);
      assert.equal(summariseEntry(paint, history.at(-1)!), `Moved out, as what it was in was ${became}`);
    });
  }

  it('moves what the device had not seen to the Inbox when a project goes', async () => {
    for (const [name, column] of [
      [OperationName.deleteProject, 'deleted_at'],
      [OperationName.completeProject, 'completed_at'],
      [OperationName.dropProject, 'dropped_at'],
    ] as const) {
      const projectId = await project();
      const sand = await task('Sand', { projectId });
      const [paint, buy] = [crypto.randomUUID(), crypto.randomUUID()];
      await desktop(OperationName.createTask, added(paint, { title: 'Paint', project_id: projectId }));
      await desktop(OperationName.createTask, added(buy, { title: 'Buy paint', project_id: projectId, parent_id: paint }));

      const beneath = name === OperationName.dropProject ? [] : [sand];
      assert.equal(await phone(name, alongside('projects', projectId, column, beneath), { beneath: [sand] }), 'applied');

      const saved = await h.sql`SELECT id, project_id, parent_id FROM tasks WHERE id IN ${h.sql([paint, buy])}`;
      assert.deepEqual(Object.fromEntries(saved.map((t) => [t.id, [t.project_id, t.parent_id]])), { [paint]: [null, null], [buy]: [null, paint] });
      assert.deepEqual([await isOpen(paint), await isOpen(buy)], [true, true]);
      assert.deepEqual((await about(paint, buy, sand)).map((c) => [c.entityId, c.kind]), [[paint, 'relocated']]);
    }
  });

  it('says nothing of what goes along beneath something dropped before', async () => {
    for (const [name, column] of [
      [OperationName.deleteProject, 'deleted_at'],
      [OperationName.completeProject, 'completed_at'],
    ] as const) {
      const projectId = await project();
      const walls = await task('Do the walls', { projectId });
      const paint = await task('Paint', { projectId, parentId: walls });
      const buy = await task('Buy paint', { projectId, parentId: paint });
      await desktop(OperationName.dropTask, alongside('tasks', walls, 'dropped_at'), { beneath: [paint, buy] });

      await phone(name, alongside('projects', projectId, column, [walls, paint, buy]));

      assert.deepEqual(await about(walls, paint, buy), []);
    }
  });

  it('ends a repeating task with what it is in when the occurrence the device knew of had just been completed', async () => {
    for (const [name, column] of [
      [OperationName.completeProject, 'completed_at'],
      [OperationName.dropProject, 'dropped_at'],
      [OperationName.deleteProject, 'deleted_at'],
    ] as const) {
      const projectId = await project('Spring clean');
      const plants = await task('Water the plants', { projectId });
      const water = await task('Fill the can', { projectId, parentId: plants });
      await perform(OperationName.setTaskRepeat, { taskId: plants, mode: 'after_completion', timeZone: 'Europe/London' });
      await phone(OperationName.completeTask, alongside('tasks', plants, 'completed_at', [water]));
      const next = (await h.sql`SELECT id FROM tasks WHERE project_id = ${projectId} AND completed_at IS NULL`).map((t) => t.id as string);
      assert.equal(next.length, 2);

      const beneath = [plants, water];
      await desktop(name, alongside('projects', projectId, column, name === OperationName.dropProject ? [] : beneath), { beneath });

      const left = await h.sql`SELECT project_id FROM tasks WHERE id IN ${h.sql(next)}`;
      assert.deepEqual(left.map((t) => t.project_id), [projectId, projectId]);
      assert.deepEqual(await about(...next), []);
    }
  });

  it('keeps the next occurrence of a repeating task when it has been changed since', async () => {
    const projectId = await project('Spring clean');
    const plants = await task('Water the plants', { projectId });
    await perform(OperationName.setTaskRepeat, { taskId: plants, mode: 'after_completion', timeZone: 'Europe/London' });
    await phone(OperationName.completeTask, alongside('tasks', plants, 'completed_at'));
    const [next] = await h.sql`SELECT id FROM tasks WHERE project_id = ${projectId} AND completed_at IS NULL`;
    await phone(OperationName.renameTask, patch('tasks', next!.id, { title: 'Water the plants and the lawn' }, { title: 'Water the plants' }));

    await desktop(OperationName.completeProject, alongside('projects', projectId, 'completed_at', [plants]));

    assert.equal(await isOpen(next!.id), true);
    assert.deepEqual((await about(next!.id)).map((c) => c.kind), ['relocated']);
  });

  it('leaves alone what had been moved out first, and lists that', async () => {
    const [projectId, garden] = [await project(), await project('Garden')];
    const [sand, shed] = [await task('Sand', { projectId }), await task('Paint the shed', { projectId, position: 'a1' })];
    await desktop(OperationName.moveTask, patch('tasks', shed, { project_id: garden, position: 'a0' }, { project_id: projectId, parent_id: null, position: 'a1' }), { at: '08:30' });

    await phone(OperationName.deleteProject, alongside('projects', projectId, 'deleted_at', [sand, shed]), { at: '07:15' });

    assert.deepEqual([await isOpen(sand), await isOpen(shed)], [false, true]);
    const [conflict, ...others] = await about(shed);
    assert.equal(others.length, 0);
    assert.equal((await worded(conflict!)).message, `Deleted on the phone (${on('07:15')}), but that could not be done. It had been moved out of “Redecorate” by then.`);
  });

  it('keeps a tag added beneath one that is deleted', async () => {
    const [people, family, friends] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await perform(OperationName.createTag, { tagId: people, name: 'People', parentId: null, position: 'a0' });
    await perform(OperationName.createTag, { tagId: family, name: 'Family', parentId: people, position: 'a0' });
    await desktop(OperationName.createTag, [{ op: 'PUT', table: 'tags', id: friends, data: { name: 'Friends', parent_id: people, position: 'a1' } }]);

    const entries = [people, family].flatMap((id) => patch('tags', id, { deleted_at: '2026-11-13T07:15:00.000Z' }, { deleted_at: null }));
    assert.equal(await phone(OperationName.deleteTag, entries), 'applied');

    const left = await h.sql`SELECT id, parent_id FROM tags WHERE deleted_at IS NULL AND id IN ${h.sql([people, family, friends])}`;
    assert.deepEqual(left.map((t) => [t.id, t.parent_id]), [[friends, null]]);
    assert.deepEqual((await about(friends)).map((c) => c.kind), ['relocated']);
  });

  it('takes everything along when the application is used directly', async () => {
    const projectId = await project();
    const taskId = await task('Sand', { projectId });

    await perform(OperationName.deleteProject, { projectId });

    assert.equal(await isOpen(taskId), false);
    assert.deepEqual(await about(taskId), []);
  });
});

/** The whole of a device's copy of a row, as the desktop sends with each change. */
async function copyOf(table: string, id: string): Promise<Values> {
  const [row] = await h.sql`SELECT * FROM ${h.sql(table)} WHERE id = ${id}`;
  const { id: _id, ...values } = row!;
  return values;
}
const deletedAt = '2026-11-13T07:15:00.000Z';
const undo = (table: string, id: string): Entry[] => [{ op: 'PATCH', table, id, data: { deleted_at: null }, old: { deleted_at: deletedAt } }];

describe('an edit on one device and a deletion on another', () => {
  for (const first of ['the edit', 'the deletion']) {
    it(`keeps the deletion, and the edit with it, when ${first} arrives first`, async () => {
      const projectId = await project();
      const paint = await task('Paint', { projectId });
      const sand = await task('Sand', { projectId, parentId: paint });
      const copies = [await copyOf('tasks', paint), await copyOf('tasks', sand)];
      const edit = () => phone(OperationName.renameTask, patch('tasks', sand, { title: 'Sand twice' }, { title: 'Sand' }), { at: '08:30' });
      const remove = () => desktop(OperationName.deleteTask, [paint, sand].map((id, i) => ({ op: 'PATCH', table: 'tasks', id, data: { deleted_at: deletedAt }, old: copies[i]! })), { at: '07:15' });

      for (const send of first === 'the edit' ? [edit, remove] : [remove, edit]) assert.equal(await send(), 'applied');

      assert.deepEqual(await outline(projectId), []);
      assert.deepEqual(await about(paint), []);
      const [conflict, ...others] = await about(sand);
      assert.equal(others.length, 0);
      assert.deepEqual(await worded(conflict!), {
        name: 'Sand twice',
        message: `Changed on the phone (${on('08:30')}), but deleted on the desktop (${on('07:15')}). It is still deleted. Undoing the deletion brings it back with the change.`,
        details: [{ label: 'Title', before: 'Sand', after: 'Sand twice' }],
      });
      assert.ok((await h.application.history(sand)).some((entry) => entry.changes.some((change) => change.after?.title === 'Sand twice')));

      assert.equal(await desktop(OperationName.undoDeletion, [...undo('tasks', sand), ...undo('tasks', paint)]), 'applied');

      assert.deepEqual(await outline(projectId), ['Paint', '  Sand twice']);
      assert.deepEqual(await about(sand, paint), []);
    });
  }

  it('lists several edits to one deleted item together', async () => {
    const taskId = await task('Buy paint');
    await desktop(OperationName.deleteTask, alongside('tasks', taskId, 'deleted_at'));

    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint' }));
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy red paint' }, { title: 'Buy blue paint' }));
    await phone(OperationName.editTaskNote, patch('tasks', taskId, { note: 'Two tins' }, { note: '' }));

    const conflicts = await about(taskId);
    assert.deepEqual(await Promise.all(conflicts.map(async (c) => (await worded(c)).details)), [
      [
        { label: 'Title', before: 'Buy paint', after: 'Buy red paint' },
        { label: 'Note', before: 'none', after: 'Two tins' },
      ],
    ]);
  });

  it('says nothing of a deletion that met no edit, or of one made knowing of the edit', async () => {
    const taskId = await task('Buy paint');
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint' }));
    const copy = await copyOf('tasks', taskId);

    await desktop(OperationName.deleteTask, patch('tasks', taskId, { deleted_at: deletedAt }, copy));

    assert.deepEqual(await about(taskId), []);
  });

  it('keeps what else was done to the task: finishing it, moving it and tagging it', async () => {
    const [projectId, garden, tagId] = [await project(), await project('Garden'), crypto.randomUUID()];
    await perform(OperationName.createTag, { tagId, name: 'Errands', parentId: null, position: 'a0' });
    const [done, moved, tagged] = [await task('Sand', { projectId }), await task('Dig', { projectId }), await task('Buy paint', { projectId, position: 'a1' })];
    for (const id of [done, moved, tagged]) await desktop(OperationName.deleteTask, alongside('tasks', id, 'deleted_at'));

    assert.equal(await phone(OperationName.completeTask, alongside('tasks', done, 'completed_at')), 'applied');
    assert.equal(await phone(OperationName.moveTask, patch('tasks', moved, { project_id: garden, position: 'a0' }, { project_id: projectId, position: 'a0' })), 'applied');
    assert.equal(await phone(OperationName.tagTask, [{ op: 'PUT', table: 'task_tags', id: crypto.randomUUID(), data: { task_id: tagged, tag_id: tagId } }]), 'applied');

    assert.deepEqual((await about(done, moved, tagged)).map((c) => c.kind), ['deleted', 'deleted', 'deleted']);
    assert.deepEqual((await worded((await about(tagged))[0]!)).details, [{ label: 'Tag', after: 'Errands' }]);
    for (const id of [done, moved, tagged]) await desktop(OperationName.undoDeletion, undo('tasks', id));
    assert.deepEqual(await outline(garden), ['Dig']);
    assert.deepEqual(await outline(projectId), ['Sand', 'Buy paint']);
    assert.equal(await isOpen(done), false);
    assert.equal((await h.sql`SELECT 1 FROM task_tags WHERE task_id = ${tagged}`).length, 1);
  });

  it('creates the next occurrence of a repeating task completed while it was deleted, once that is undone', async () => {
    const projectId = await project();
    const taskId = await task('Pay the rent', { projectId });
    await perform(OperationName.setTaskDue, { taskId, dueAt: '2026-11-20T17:00:00.000Z' });
    await perform(OperationName.setTaskRepeat, { taskId, mode: 'fixed', timeZone: 'Europe/London' });
    await desktop(OperationName.deleteTask, alongside('tasks', taskId, 'deleted_at'));

    await phone(OperationName.completeTask, alongside('tasks', taskId, 'completed_at'));
    assert.deepEqual(await outline(projectId), []);

    await desktop(OperationName.undoDeletion, undo('tasks', taskId));
    assert.deepEqual(await outline(projectId), ['Pay the rent', 'Pay the rent']);
  });

  it('keeps the completion of what went along with it, whichever arrives first', async () => {
    for (const first of ['the completion', 'the deletion']) {
      const projectId = await project();
      const [walls, second] = [await task('Do the walls', { projectId }), await project('Garden')];
      const [sand, dig] = [await task('Sand', { projectId, parentId: walls }), await task('Dig', { projectId: second })];
      const unseen = await task('Plant', { projectId: second, position: 'a1' });
      // A repeat ends with what it is in.
      await perform(OperationName.setTaskRepeat, { taskId: sand, mode: 'after_completion', timeZone: 'Europe/London' });
      const complete = async () => {
        await phone(OperationName.completeTask, alongside('tasks', walls, 'completed_at', [sand]));
        await phone(OperationName.completeProject, alongside('projects', second, 'completed_at', [dig]));
      };
      const remove = async () => {
        await desktop(OperationName.deleteTask, alongside('tasks', walls, 'deleted_at', [sand]));
        await desktop(OperationName.deleteProject, alongside('projects', second, 'deleted_at', [dig, unseen]));
      };
      for (const send of first === 'the completion' ? [complete, remove] : [remove, complete]) await send();

      await desktop(OperationName.undoDeletion, undo('tasks', walls));
      await desktop(OperationName.undoDeletion, undo('projects', second));

      assert.deepEqual(await outline(projectId), ['Do the walls', '  Sand'], first);
      assert.deepEqual(await outline(second), ['Dig'], first);
      const done = await h.sql`SELECT id FROM tasks WHERE completed_at IS NOT NULL AND id IN ${h.sql([walls, sand, dig, unseen])}`;
      assert.deepEqual(new Set(done.map((t) => t.id)), new Set([walls, sand, dig]), first);
      // Only what the phone did not know of, which came out of what it completed.
      assert.deepEqual(new Set((await about(walls, sand, second, dig, unseen)).map((c) => c.entityId)), new Set([unseen]), first);
    }
  });

  it('says so when a task completed along with something deleted had been moved out of it', async () => {
    const [projectId, garden] = [await project(), await project('Garden')];
    const shed = await task('Paint the shed', { projectId });
    await desktop(OperationName.moveTask, patch('tasks', shed, { project_id: garden, position: 'a0' }, { project_id: projectId, parent_id: null, position: 'a0' }));
    await desktop(OperationName.deleteProject, alongside('projects', projectId, 'deleted_at'));

    await phone(OperationName.completeProject, alongside('projects', projectId, 'completed_at', [shed]));

    assert.equal(await isOpen(shed), true);
    assert.deepEqual((await about(shed)).map((c) => c.kind), ['refused']);
  });

  it('leaves one of a repeating task that was reopened while it was deleted, once that is undone', async () => {
    for (const whole of [false, true]) {
      const projectId = await project();
      const taskId = await task('Pay the rent', { projectId });
      const check = await task('Check the amount', { projectId, parentId: taskId });
      await perform(OperationName.setTaskRepeat, { taskId, mode: 'after_completion', timeZone: 'Europe/London' });
      await perform(OperationName.completeTask, { taskId });
      const next = (await h.sql`SELECT id FROM tasks WHERE project_id = ${projectId} AND completed_at IS NULL`).map((t) => t.id as string);
      if (whole) await desktop(OperationName.deleteProject, alongside('projects', projectId, 'deleted_at', [taskId, check, ...next]));
      else await desktop(OperationName.deleteTask, alongside('tasks', taskId, 'deleted_at', [check]));

      await phone(OperationName.reopenTask, patch('tasks', taskId, { completed_at: null }, { completed_at: '2026-11-13T07:00:00.000Z' }));
      // Until then the repeat carries on.
      if (!whole) assert.deepEqual(await outline(projectId), ['Pay the rent', '  Check the amount']);
      await desktop(OperationName.undoDeletion, whole ? undo('projects', projectId) : undo('tasks', taskId));

      assert.deepEqual(await outline(projectId), ['Pay the rent', '  Check the amount']);
      assert.equal(await isOpen(taskId), true);
    }
  });

  it('keeps where a task was put beneath another, when both had been deleted', async () => {
    const projectId = await project();
    const [paint, sand, buy] = [await task('Paint', { projectId }), await task('Sand', { projectId, position: 'a1' }), await task('Buy paint', { projectId, position: 'a2' })];
    await desktop(OperationName.deleteProject, alongside('projects', projectId, 'deleted_at', [paint, sand, buy]));
    const nest = (id: string, parentId: string) => phone(OperationName.nestTask, patch('tasks', id, { parent_id: parentId }, { parent_id: null }));

    assert.equal(await nest(sand, paint), 'applied');
    assert.equal(await nest(paint, sand), 'would_nest_in_itself');
    assert.equal(await desktop(OperationName.nestTask, patch('tasks', await task('Dig'), { parent_id: paint }, { parent_id: null })), 'not_found');
    assert.deepEqual((await about(sand)).map((c) => c.kind), ['deleted']);
    await desktop(OperationName.undoDeletion, undo('projects', projectId));

    assert.deepEqual(await outline(projectId), ['Paint', '  Sand', 'Buy paint']);
    assert.deepEqual(await about(sand, buy), []);
  });

  it('lists reopening something deleted once, though it had been finished elsewhere too', async () => {
    const taskId = await task('Paint');
    // Completed and reopened on the phone while the desktop completed and then deleted it.
    await desktop(OperationName.completeTask, alongside('tasks', taskId, 'completed_at'));
    await desktop(OperationName.deleteTask, patch('tasks', taskId, { deleted_at: deletedAt }, { deleted_at: null, completed_at: deletedAt }));
    await phone(OperationName.completeTask, patch('tasks', taskId, { completed_at: '2026-11-13T07:05:00.000Z' }, { completed_at: null }));

    await phone(OperationName.reopenTask, patch('tasks', taskId, { completed_at: null }, { completed_at: '2026-11-13T07:05:00.000Z' }));

    assert.deepEqual((await about(taskId)).map((c) => c.kind), ['deleted']);
  });

  it('does the same for projects, folders and tags', async () => {
    const [projectId, folderId, tagId] = [await project(), crypto.randomUUID(), crypto.randomUUID()];
    await perform(OperationName.createFolder, { folderId, name: 'Home', parentId: null, position: 'a0' });
    await perform(OperationName.createTag, { tagId, name: 'Errands', parentId: null, position: 'a0' });
    for (const [table, id, remove, rename, name] of [
      ['projects', projectId, OperationName.deleteProject, OperationName.renameProject, 'Redecorate'],
      ['folders', folderId, OperationName.deleteFolder, OperationName.renameFolder, 'Home'],
      ['tags', tagId, OperationName.deleteTag, OperationName.renameTag, 'Errands'],
    ] as const) {
      await desktop(remove, patch(table, id, { deleted_at: deletedAt }, { deleted_at: null }));
      await phone(rename, patch(table, id, { name: 'Renamed' }, { name }));
      assert.deepEqual((await about(id)).map((c) => c.kind), ['deleted'], table);

      assert.equal(await desktop(OperationName.undoDeletion, undo(table, id)), 'applied');

      assert.deepEqual(await h.sql`SELECT name, deleted_at FROM ${h.sql(table)} WHERE id = ${id}`.then(([row]) => ({ ...row })), { name: 'Renamed', deleted_at: null });
      assert.deepEqual(await about(id), []);
    }
  });

  it('holds on to a tag deleted elsewhere for the tasks it was put on', async () => {
    const tagId = crypto.randomUUID();
    await perform(OperationName.createTag, { tagId, name: 'Errands', parentId: null, position: 'a0' });
    const [before, unseen, after, created] = [await task('Post the letter'), await task('Buy stamps'), await task('Buy milk'), crypto.randomUUID()];
    const link = (taskId: string): Entry => ({ op: 'PUT', table: 'task_tags', id: crypto.randomUUID(), data: { task_id: taskId, tag_id: tagId } });
    const seen = link(before);
    await perform(OperationName.tagTask, { taskTagId: seen.id, taskId: before, tagId });
    await phone(OperationName.tagTask, [link(unseen)]);

    // The desktop knew of only one task with the tag.
    await desktop(OperationName.deleteTag, [...patch('tags', tagId, { deleted_at: deletedAt }, { deleted_at: null }), { op: 'DELETE', table: 'task_tags', id: seen.id, old: { task_id: before, tag_id: tagId } }]);
    await phone(OperationName.tagTask, [link(after)]);
    await phone(OperationName.createTask, [{ op: 'PUT', table: 'tasks', id: created, data: { title: 'Buy eggs', created_at: '2026-11-13T08:30:00.000Z' } }, link(created)]);

    const [conflict, ...others] = await about(tagId);
    assert.deepEqual([conflict?.kind, others.length], ['deleted', 0]);
    assert.deepEqual((await worded(conflict!)).details, ['Buy stamps', 'Buy milk', 'Buy eggs'].map((after) => ({ label: 'Put on', after })));

    await desktop(OperationName.undoDeletion, undo('tags', tagId));
    const tagged = await h.sql`SELECT task_id FROM task_tags WHERE tag_id = ${tagId}`;
    assert.deepEqual(new Set(tagged.map((t) => t.task_id)), new Set([before, unseen, after, created]));
  });

  it('does not hold on to it for a task it was taken off again', async () => {
    const tagId = crypto.randomUUID();
    await perform(OperationName.createTag, { tagId, name: 'Errands', parentId: null, position: 'a0' });
    const [milk, stamps] = [await task('Buy milk'), await task('Buy stamps')];
    await desktop(OperationName.deleteTag, patch('tags', tagId, { deleted_at: deletedAt }, { deleted_at: null }));
    const links = [milk, stamps].map((taskId): Entry => ({ op: 'PUT', table: 'task_tags', id: crypto.randomUUID(), data: { task_id: taskId, tag_id: tagId } }));
    for (const link of links) await phone(OperationName.tagTask, [link]);
    const untag = (index: number) => phone(OperationName.untagTask, [{ op: 'DELETE', table: 'task_tags', id: links[index]!.id, old: links[index]!.data! }]);

    await untag(0);
    const [conflict] = await about(tagId);
    assert.deepEqual((await worded(conflict!)).details, [{ label: 'Put on', after: 'Buy stamps' }]);
    await untag(1);
    assert.deepEqual(await about(tagId), []);

    await desktop(OperationName.undoDeletion, undo('tags', tagId));
    assert.deepEqual([...(await h.sql`SELECT task_id FROM task_tags WHERE tag_id = ${tagId}`)], []);
  });

  it('lists a tag put on a task elsewhere, though the device knew of another in the same group on it', async () => {
    const [people, alice, bob] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const [tagId, name, parentId] of [[people, 'People', null], [alice, 'Alice', people], [bob, 'Bob', people]] as const) {
      await perform(OperationName.createTag, { tagId, name, parentId, position: 'a0' });
    }
    const [taskId, known] = [await task('Plan the party'), crypto.randomUUID()];
    await perform(OperationName.tagTask, { taskTagId: known, taskId, tagId: alice });
    await phone(OperationName.tagTask, [{ op: 'PUT', table: 'task_tags', id: crypto.randomUUID(), data: { task_id: taskId, tag_id: bob } }]);

    await desktop(OperationName.deleteTag, [
      ...[people, alice, bob].flatMap((id) => patch('tags', id, { deleted_at: deletedAt }, { deleted_at: null })),
      { op: 'DELETE', table: 'task_tags', id: known, old: { task_id: taskId, tag_id: alice } },
    ]);

    assert.deepEqual((await about(people, alice, bob)).map((c) => [c.entityId, c.kind]), [[bob, 'deleted']]);
  });
});

describe('undoing a deletion', () => {
  it('puts back what had been moved out to save it, unless it has moved again', async () => {
    const [projectId, garden] = [await project(), await project('Garden')];
    const paint = await task('Paint', { projectId });
    const [buy, borrow, clean] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await phone(OperationName.createTask, added(buy, { title: 'Buy brushes', project_id: projectId, parent_id: paint }));
    await phone(OperationName.createTask, added(borrow, { title: 'Borrow a ladder', project_id: projectId, parent_id: paint }));
    await desktop(OperationName.deleteTask, alongside('tasks', paint, 'deleted_at'));
    await phone(OperationName.createTask, added(clean, { title: 'Clean brushes', project_id: projectId, parent_id: paint, position: 'a4' }));
    assert.deepEqual((await outline(projectId)).sort(), ['Borrow a ladder', 'Buy brushes', 'Clean brushes']);
    await perform(OperationName.moveTask, { taskId: borrow, projectId: garden, position: 'a0' });

    await desktop(OperationName.undoDeletion, undo('tasks', paint));

    assert.deepEqual(await outline(projectId), ['Paint', '  Clean brushes', '  Buy brushes']);
    assert.deepEqual(await outline(garden), ['Borrow a ladder']);
    assert.deepEqual((await h.sql`SELECT parent_id FROM tasks WHERE id = ${borrow}`).map((t) => t.parent_id), [null]);
    assert.deepEqual(await about(paint, buy, borrow, clean), []);
  });

  it('brings a task back to the Inbox, and says so, when its project has gone since', async () => {
    const projectId = await project();
    const taskId = await task('Paint', { projectId });
    await desktop(OperationName.deleteTask, alongside('tasks', taskId, 'deleted_at'));
    await perform(OperationName.deleteProject, { projectId });

    await desktop(OperationName.undoDeletion, undo('tasks', taskId));

    assert.ok((await h.application.inbox()).some((t) => t.id === taskId));
    assert.deepEqual((await about(taskId)).map((c) => c.kind), ['relocated']);
  });

  it('brings back what was dropped as it was, with the tasks in it', async () => {
    const [projectId, second] = [await project(), await project('Garden')];
    const [sand, paint, walls] = [await task('Sand', { projectId }), await task('Paint', { projectId, position: 'a1' }), await task('Do the walls', { projectId: second })];
    const buy = await task('Buy paint', { projectId: second, parentId: walls });
    await perform(OperationName.dropProject, { projectId });
    await perform(OperationName.dropTask, { taskId: walls });
    for (const id of [projectId, second]) await perform(OperationName.deleteProject, { projectId: id });

    for (const id of [projectId, second]) await desktop(OperationName.undoDeletion, undo('projects', id));

    assert.deepEqual(await outline(projectId), ['Sand', 'Paint']);
    assert.deepEqual(await outline(second), ['Do the walls', '  Buy paint']);
    assert.deepEqual(await about(projectId, sand, paint, walls, buy), []);
  });

  it('takes a task out, and says so, when what it is in was finished on a device that did not know of it', async () => {
    const projectId = await project();
    const sand = await task('Sand', { projectId });
    await desktop(OperationName.deleteProject, alongside('projects', projectId, 'deleted_at', [sand]));
    await phone(OperationName.completeProject, alongside('projects', projectId, 'completed_at'));

    await desktop(OperationName.undoDeletion, undo('projects', projectId));

    assert.ok((await h.application.inbox()).some((t) => t.id === sand));
    assert.deepEqual((await about(projectId, sand)).map((c) => [c.entityId, c.kind]), [[sand, 'relocated']]);
  });

  it('goes on listing what had been moved out of something still finished', async () => {
    const projectId = await project();
    const paint = crypto.randomUUID();
    await phone(OperationName.completeProject, alongside('projects', projectId, 'completed_at'));
    await desktop(OperationName.createTask, added(paint, { title: 'Paint', project_id: projectId }));
    await perform(OperationName.deleteProject, { projectId });

    await desktop(OperationName.undoDeletion, undo('projects', projectId));

    assert.ok((await h.application.inbox()).some((t) => t.id === paint));
    assert.deepEqual((await about(paint)).map((c) => c.kind), ['relocated']);
  });

  it('brings back only what that deletion took, once', async () => {
    const projectId = await project();
    const [paint, sand] = [await task('Paint', { projectId }), await task('Sand', { projectId, position: 'a1' })];
    await perform(OperationName.deleteTask, { taskId: sand });
    await perform(OperationName.deleteProject, { projectId });

    assert.equal(await desktop(OperationName.undoDeletion, [...undo('projects', projectId), ...undo('tasks', paint)]), 'applied');
    assert.equal(await phone(OperationName.undoDeletion, undo('projects', projectId)), 'applied');

    assert.deepEqual(await outline(projectId), ['Paint']);
    assert.equal(await isOpen(sand), false);
  });

  it('designates again the folder and the People tag it stopped being so', async () => {
    const [folderId, tagId] = [crypto.randomUUID(), crypto.randomUUID()];
    await perform(OperationName.createFolder, { folderId, name: 'Home', parentId: null, position: 'a0' });
    await perform(OperationName.createTag, { tagId, name: 'People', parentId: null, position: 'a0' });
    await perform(OperationName.designateFolder, { scope: 'personal', folderId });
    await perform(OperationName.designatePeopleTag, { tagId });
    await perform(OperationName.deleteFolder, { folderId });
    await perform(OperationName.deleteTag, { tagId });

    await desktop(OperationName.undoDeletion, undo('folders', folderId));
    await desktop(OperationName.undoDeletion, undo('tags', tagId));

    const [settings] = await h.sql`SELECT personal_folder_id, people_tag_id FROM settings`;
    assert.deepEqual({ ...settings }, { personal_folder_id: folderId, people_tag_id: tagId });
  });
});

describe('finishing and reopening on different devices', () => {
  const reopen = (...ids: string[]): Entry[] => ids.flatMap((id) => patch('tasks', id, { completed_at: null }, { completed_at: '2026-11-13T07:00:00.000Z' }));

  it('says so when reopening a task brings back what it is in, finished elsewhere', async () => {
    for (const [name, column, word] of [
      [OperationName.completeProject, 'completed_at', 'Completed'],
      [OperationName.dropProject, 'dropped_at', 'Dropped'],
    ] as const) {
      const projectId = await project();
      const paint = await task('Paint', { projectId });
      const sand = await task('Sand', { projectId, parentId: paint });
      await perform(OperationName.completeTask, { taskId: sand });
      await phone(OperationName.completeTask, alongside('tasks', paint, 'completed_at'), { at: '07:15' });
      await phone(name, alongside('projects', projectId, column), { at: '07:15', beneath: [] });

      assert.equal(await desktop(OperationName.reopenTask, reopen(sand), { at: '08:30' }), 'applied');

      assert.deepEqual(await outline(projectId), ['Paint', '  Sand']);
      assert.deepEqual([await isOpen(sand), await isOpen(paint)], [true, true]);
      assert.deepEqual(await about(sand), []);
      assert.equal((await worded((await about(paint))[0]!)).message, `Completed on the phone (${on('07:15')}), but brought back by reopening “Sand”, which is in it, on the desktop (${on('08:30')}).`);
      assert.equal((await worded((await about(projectId))[0]!)).message, `${word} on the phone (${on('07:15')}), but brought back by reopening “Sand”, which is in it, on the desktop (${on('08:30')}).`);
    }
  });

  it('says nothing when the device knew what it was bringing back', async () => {
    const projectId = await project();
    const paint = await task('Paint', { projectId });
    const sand = await task('Sand', { projectId, parentId: paint });
    await perform(OperationName.completeProject, { projectId });

    await desktop(OperationName.reopenProject, patch('projects', projectId, { completed_at: null }, { completed_at: '2026-11-13T07:00:00.000Z' }));
    await desktop(OperationName.reopenTask, reopen(sand, paint));

    assert.deepEqual([await isOpen(sand), await isOpen(paint)], [true, true]);
    assert.deepEqual(await about(sand, paint, projectId), []);
  });

  it('puts back what had been moved out of something, once that is reopened', async () => {
    const [projectId, garden] = [await project('Decorate'), await project('Garden')];
    const walls = await task('Do the walls', { projectId });
    const [sand, buy, paint, borrow] = [await task('Sand', { projectId, parentId: walls }), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await phone(OperationName.createTask, added(buy, { title: 'Buy paint', project_id: projectId }));
    await phone(OperationName.createTask, added(paint, { title: 'Paint', project_id: projectId, parent_id: walls }));
    await phone(OperationName.createTask, added(borrow, { title: 'Borrow a ladder', project_id: projectId, position: 'a6' }));

    await desktop(OperationName.dropProject, alongside('projects', projectId, 'dropped_at'), { beneath: [walls, sand] });
    assert.deepEqual((await about(buy, paint, borrow)).map((c) => c.kind), ['relocated', 'relocated', 'relocated']);
    await perform(OperationName.moveTask, { taskId: borrow, projectId: garden, position: 'a0' });
    await desktop(OperationName.reopenProject, patch('projects', projectId, { dropped_at: null }, { dropped_at: '2026-11-13T07:15:00.000Z' }));

    assert.deepEqual(await outline(projectId), ['Do the walls', '  Sand', '  Paint', 'Buy paint']);
    assert.deepEqual(await outline(garden), ['Borrow a ladder']);
    assert.deepEqual(await about(buy, paint, borrow), []);
    const history = await h.application.history(buy);
    assert.equal(summariseEntry(buy, history.at(-1)!), 'Put back, as what it was in was reopened');
  });

  it('does the same for what was beneath a task', async () => {
    const projectId = await project();
    const walls = await task('Do the walls', { projectId });
    const [sand, paint] = [await task('Sand', { projectId, parentId: walls }), crypto.randomUUID()];
    await desktop(OperationName.createTask, added(paint, { title: 'Paint', project_id: projectId, parent_id: sand }));
    await phone(OperationName.completeTask, alongside('tasks', walls, 'completed_at', [sand]));
    assert.deepEqual(await outline(projectId), ['Do the walls', '  Sand', 'Paint']);

    // What it was put beneath is still completed, so it stays out.
    await phone(OperationName.reopenTask, reopen(walls));
    assert.deepEqual(await outline(projectId), ['Do the walls', '  Sand', 'Paint']);
    assert.deepEqual((await about(paint)).map((c) => c.kind), ['relocated']);

    await phone(OperationName.reopenTask, reopen(sand));
    assert.deepEqual(await outline(projectId), ['Do the walls', '  Sand', '    Paint']);
    assert.deepEqual(await about(paint), []);
  });

  it('keeps the first when something is completed on one device and dropped on another, and lists the other', async () => {
    const [taskId, projectId] = [await task('Paint'), await project()];
    await phone(OperationName.dropTask, alongside('tasks', taskId, 'dropped_at'), { at: '07:15', beneath: [] });
    await phone(OperationName.completeProject, alongside('projects', projectId, 'completed_at'));

    await desktop(OperationName.completeTask, alongside('tasks', taskId, 'completed_at'), { at: '08:30' });
    await desktop(OperationName.dropProject, alongside('projects', projectId, 'dropped_at'), { beneath: [] });

    const [saved] = await h.sql`SELECT completed_at, dropped_at IS NOT NULL AS dropped FROM tasks WHERE id = ${taskId}`;
    assert.deepEqual({ ...saved }, { completed_at: null, dropped: true });
    const [conflict, ...others] = [...(await about(taskId)), ...(await about(projectId))];
    assert.deepEqual(others.map((c) => c.kind), ['refused']);
    assert.equal((await worded(conflict!)).message, `Completed on the desktop (${on('08:30')}), but that could not be done. It had already been dropped.`);
  });

  it('says nothing when both devices did the same', async () => {
    const taskId = await task('Paint');
    for (const device of [phone, desktop]) await device(OperationName.completeTask, alongside('tasks', taskId, 'completed_at'));
    assert.deepEqual(await about(taskId), []);
  });
});

describe('dealing with a conflict', () => {
  it('stops listing it, once, whichever device does so', async () => {
    const taskId = await task('Buy paint');
    await desktop(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy white paint' }, { title: 'Buy paint' }));
    await phone(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy blue paint' }, { title: 'Buy paint' }));
    const [conflict] = await about(taskId);

    // Putting the title back is an edit of what is there now, so it replaces nothing unseen.
    await desktop(OperationName.renameTask, patch('tasks', taskId, { title: 'Buy white paint' }, { title: 'Buy blue paint' }));
    const resolve = () => desktop(OperationName.resolveConflict, patch('conflicts', conflict!.id, { resolved_at: '2026-11-13T09:00:00.000Z' }, { resolved_at: null }));
    assert.deepEqual([await resolve(), await resolve()], ['applied', 'applied']);

    assert.deepEqual(await about(taskId), []);
    assert.equal((await h.application.task(taskId))?.title, 'Buy white paint');
  });
});
