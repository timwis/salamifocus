import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { describeChanges, OperationName, successorId, summariseEntry, type HistoryEntry } from '@salamifocus/domain';
import { captureRequest, createHarness, createHttpHarness, renameRequest, request, type Harness } from './harness.ts';

let h: Harness;
let api: Awaited<ReturnType<typeof createHttpHarness>>;
before(async () => {
  h = await createHarness();
  api = await createHttpHarness(h);
});
after(() => h.close());

const apply = async (name: string, args: Record<string, unknown>) =>
  assert.equal((await h.application.execute(request(name, args))).outcome, 'applied');

describe('an item’s history', () => {
  it('names the projects, tags and tasks its changes refer to, as they are now called', async () => {
    const [projectId, tagId, parentId, taskId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await apply(OperationName.createProject, { projectId, name: 'Decorating', kind: 'project', position: 'a0' });
    await apply(OperationName.createTag, { tagId, name: 'Errands', position: 'a0' });
    await apply(OperationName.createTask, { taskId: parentId, projectId, title: 'Paint the hall', position: 'a0' });
    await apply(OperationName.createTask, { taskId, projectId, parentId, title: 'Buy paint', position: 'a0', tags: [{ taskTagId: crypto.randomUUID(), tagId }] });
    await apply(OperationName.renameProject, { projectId, name: 'Redecorate the hall' });
    await apply(OperationName.deleteTag, { tagId });
    await apply(OperationName.moveTask, { taskId, projectId: null });

    const [created, untagged, moved] = await h.application.history(taskId);

    assert.deepEqual(created?.names, { [projectId]: 'Redecorate the hall', [parentId]: 'Paint the hall', [taskId]: 'Buy paint', [tagId]: 'Errands' });
    assert.equal(untagged?.names[tagId], 'Errands');
    assert.deepEqual(moved?.names, { [projectId]: 'Redecorate the hall', [parentId]: 'Paint the hall' });
  });

  it('says a next occurrence was removed, not reopened, when the task before it was reopened', async () => {
    const [taskId, tagId] = [crypto.randomUUID(), crypto.randomUUID()];
    await apply(OperationName.createTag, { tagId, name: 'Bills', position: 'a0' });
    await apply(OperationName.createTask, { taskId, title: 'Pay rent', tags: [{ taskTagId: crypto.randomUUID(), tagId }] });
    await apply(OperationName.setTaskRepeat, { taskId, mode: 'after_completion', timeZone: 'Europe/London' });
    await apply(OperationName.completeTask, { taskId });
    await apply(OperationName.reopenTask, { taskId });
    await apply(OperationName.completeTask, { taskId });

    const next = await successorId(taskId);
    const history = await h.application.history(next);

    assert.deepEqual(
      history.map((entry) => summariseEntry(next, entry)),
      ['Created as the next occurrence', 'Removed, as the one before it was reopened', 'Created as the next occurrence'],
    );
    assert.deepEqual(describeChanges(history[1]!, h.clock.now()), []);
  });

  it('is served to a signed-in client, one entry per operation', async () => {
    const token = await api.signIn('web');
    const capture = captureRequest('paint??');
    const rename = renameRequest(capture.taskId, 'Buy paint');
    for (const operation of [capture, rename, rename]) await h.application.execute(operation);

    const response = await api.request(`/api/history/${capture.taskId}`, { token });

    assert.equal(response.status, 200);
    const { entries } = (await response.json()) as { entries: HistoryEntry[] };
    assert.deepEqual(entries, await h.application.history(capture.taskId));
    assert.deepEqual(entries.map((e) => e.operation), ['capture_text', 'rename_task']);
  });

  it('is empty for an item the server has not received, and refused without a session or a sensible id', async () => {
    const token = await api.signIn('web');
    const unknown = await api.request(`/api/history/${crypto.randomUUID()}`, { token });
    assert.deepEqual(await unknown.json(), { entries: [] });
    assert.equal((await api.request(`/api/history/${crypto.randomUUID()}`)).status, 401);
    assert.equal((await api.request('/api/history/nonsense', { token })).status, 404);
  });
});
