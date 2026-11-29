import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { OperationName, successorId } from '@salamifocus/domain';
import { createHarness, request, type Harness } from './harness.ts';

// Finishing and retiring work: what each action does to whatever is nested inside.

let h: Harness;
before(async () => {
  h = await createHarness();
});
after(() => h.close());

const at = '2026-11-14T15:30:00.000Z';

async function perform(name: string, args: Record<string, unknown>) {
  const result = await h.application.execute(request(name, args));
  return result.outcome === 'applied' ? 'applied' : result.code;
}

async function project(name: string, kind = 'project', folderId: string | null = null) {
  const projectId = crypto.randomUUID();
  assert.equal(await perform(OperationName.createProject, { projectId, name, kind, folderId, position: 'a0' }), 'applied');
  return projectId;
}

async function addTask(projectId: string, title: string, parentId: string | null = null, position = 'a0') {
  const taskId = crypto.randomUUID();
  assert.equal(await perform(OperationName.createTask, { taskId, projectId, parentId, title, position, createdAt: '2026-11-13T10:00:00.000Z' }), 'applied');
  return taskId;
}

async function repeating(taskId: string) {
  assert.equal(await perform(OperationName.setTaskRepeat, { taskId, mode: 'after_completion', timeZone: 'Europe/London' }), 'applied');
}

const completedAt = async (taskId: string) => (await h.application.task(taskId))?.completedAt;

const titles = async (projectId: string, visibility?: 'available' | 'remaining' | 'everything') =>
  (await h.application.projects([projectId], visibility))[0]?.tasks.map((t) => t.title) ?? [];

describe('completing a task with unfinished tasks beneath it', () => {
  it('completes them with it, in the one operation, leaving earlier completions as they were', async () => {
    const id = await project('Repaint the hall');
    const paint = await addTask(id, 'Paint');
    const sand = await addTask(id, 'Sand the walls', paint);
    const buy = await addTask(id, 'Buy sandpaper', sand);
    const choose = await addTask(id, 'Choose a colour', paint, 'a1');
    await perform(OperationName.completeTask, { taskId: choose, completedAt: '2026-11-13T12:00:00.000Z' });

    assert.equal(await perform(OperationName.completeTask, { taskId: paint, completedAt: at }), 'applied');

    assert.deepEqual(await Promise.all([paint, sand, buy, choose].map(completedAt)), [at, at, at, '2026-11-13T12:00:00.000Z']);
    assert.deepEqual(await titles(id), []);
    const [, entry] = await h.application.history(buy);
    assert.equal(entry?.operation, 'complete_task');
    assert.equal(entry?.opId, (await h.application.history(paint)).at(-1)?.opId);
  });

  it('ends the repeats among them, unless the task itself repeats and takes them into its next occurrence', async () => {
    const id = await project('Allotment');
    const tidy = await addTask(id, 'Tidy the shed');
    const water = await addTask(id, 'Water the seedlings', tidy);
    await repeating(water);

    await perform(OperationName.completeTask, { taskId: tidy, completedAt: at });

    assert.equal(await completedAt(water), at);
    assert.equal(await h.application.task(await successorId(water)), null);

    const visit = await addTask(id, 'Visit the allotment', null, 'a1');
    const weed = await addTask(id, 'Weed the beds', visit);
    await repeating(visit);
    await repeating(weed);

    await perform(OperationName.completeTask, { taskId: visit, completedAt: at });

    // The copy beneath the next occurrence carries the repeat on.
    assert.equal(await h.application.task(await successorId(weed)), null);
    assert.deepEqual(await titles(id), ['Visit the allotment', 'Weed the beds']);
  });
});
