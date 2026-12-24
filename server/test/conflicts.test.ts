import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { describeConflict, describeMoment, itemsIn, operationMetadata, OperationName, type Conflict } from '@salamifocus/domain';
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
