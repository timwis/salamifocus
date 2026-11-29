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

const drop = (taskId: string, droppedAt = at) => perform(OperationName.dropTask, { taskId, droppedAt });
const reopen = (taskId: string) => perform(OperationName.reopenTask, { taskId });
const state = async (taskId: string) => {
  const task = await h.application.task(taskId);
  return task && { droppedAt: task.droppedAt, completedAt: task.completedAt, unavailable: task.unavailable };
};

describe('dropping a task', () => {
  it('counts what is beneath it as dropped too, and restoring it brings everything back as it was', async () => {
    const id = await project('Garden party');
    const marquee = await addTask(id, 'Hire a marquee');
    const quotes = await addTask(id, 'Get quotes', marquee);
    const measure = await addTask(id, 'Measure the lawn', marquee, 'a1');
    await perform(OperationName.completeTask, { taskId: measure, completedAt: '2026-11-13T12:00:00.000Z' });
    const invite = await addTask(id, 'Send invitations', null, 'a1');

    assert.equal(await drop(marquee), 'applied');

    assert.deepEqual(await state(marquee), { droppedAt: at, completedAt: null, unavailable: ['dropped'] });
    assert.deepEqual(await state(quotes), { droppedAt: at, completedAt: null, unavailable: ['dropped'] });
    assert.deepEqual((await state(measure))?.unavailable, ['completed']);
    assert.deepEqual(await titles(id), ['Send invitations']);
    assert.deepEqual(await titles(id, 'everything'), ['Hire a marquee', 'Get quotes', 'Measure the lawn', 'Send invitations']);
    // Only the dropped task itself changed.
    assert.equal((await h.application.history(quotes)).length, 1);
    assert.equal((await h.application.history(marquee)).at(-1)?.operation, 'drop_task');

    assert.equal(await reopen(marquee), 'applied');

    assert.deepEqual(await state(quotes), { droppedAt: null, completedAt: null, unavailable: [] });
    assert.equal(await completedAt(measure), '2026-11-13T12:00:00.000Z');
    assert.equal(await completedAt(invite), null);
  });

  it('stops a dropped task beneath a parent from blocking it', async () => {
    const id = await project('Loft');
    const board = await addTask(id, 'Board the loft');
    const ladder = await addTask(id, 'Fit a ladder', board);
    assert.deepEqual((await state(board))?.unavailable, ['blocked']);

    await drop(ladder);

    assert.deepEqual((await state(board))?.unavailable, []);
    // Completing the parent leaves what was dropped beneath it as it is.
    await perform(OperationName.completeTask, { taskId: board, completedAt: at });
    assert.deepEqual((await state(ladder))?.unavailable, ['dropped']);
  });

  it('restoring a task inside something dropped restores that too', async () => {
    const id = await project('Shed');
    const build = await addTask(id, 'Build a shed');
    const base = await addTask(id, 'Lay the base', build);
    await drop(base);
    await drop(build);

    assert.equal(await reopen(base), 'applied');

    assert.deepEqual([(await state(base))?.droppedAt, (await state(build))?.droppedAt], [null, null]);
  });

  it('leaves a completed task completed, and refuses to put new work beneath a dropped one', async () => {
    const id = await project('Porch');
    const paint = await addTask(id, 'Paint the porch');
    const done = await addTask(id, 'Sweep the porch', null, 'a1');
    await perform(OperationName.completeTask, { taskId: done, completedAt: at });
    assert.equal(await drop(done), 'applied');
    assert.deepEqual((await state(done))?.unavailable, ['completed']);

    await drop(paint);
    assert.equal(await perform(OperationName.completeTask, { taskId: paint, completedAt: at }), 'applied');
    assert.equal(await completedAt(paint), null);
    const child = { taskId: crypto.randomUUID(), projectId: id, parentId: paint, title: 'Buy brushes', position: 'a0', createdAt: at };
    assert.equal(await perform(OperationName.createTask, child), 'parent_dropped');
    assert.equal(await drop(crypto.randomUUID()), 'not_found');
  });

  it('takes a dropped task out of the Inbox and its tags', async () => {
    const taskId = crypto.randomUUID();
    const tagId = crypto.randomUUID();
    await perform(OperationName.createTag, { tagId, name: 'Someday', parentId: null, position: 'a0' });
    await perform(OperationName.createTask, { taskId, projectId: null, title: 'Learn the oboe', position: null, createdAt: at, tags: [{ taskTagId: crypto.randomUUID(), tagId }] });

    await drop(taskId);

    assert.equal((await h.application.inbox()).some((entry) => entry.id === taskId), false);
    assert.deepEqual(await h.application.tagged(tagId), []);
    assert.deepEqual((await h.application.tagged(tagId, 'everything'))[0]?.tasks.map((t) => [t.id, t.droppedAt]), [[taskId, at]]);
  });
});

describe('dropping a repeating task', () => {
  const skip = (taskId: string) => perform(OperationName.skipTask, { taskId, droppedAt: at });

  it('skips the occurrence, creating the next, or drops it completely', async () => {
    const id = await project('Chores');
    const windows = await addTask(id, 'Clean the windows');
    const gutters = await addTask(id, 'Clear the gutters', null, 'a1');
    await repeating(windows);
    await repeating(gutters);

    assert.equal(await skip(windows), 'applied');
    assert.equal(await drop(gutters), 'applied');

    assert.deepEqual((await state(windows))?.unavailable, ['dropped']);
    assert.notEqual(await h.application.task(await successorId(windows)), null);
    assert.equal(await h.application.task(await successorId(gutters)), null);
  });

  it('takes the untouched next occurrence away when a skipped one is restored', async () => {
    const id = await project('Chores');
    const mow = await addTask(id, 'Mow the lawn');
    await repeating(mow);
    await skip(mow);

    await reopen(mow);

    assert.equal(await h.application.task(await successorId(mow)), null);
    assert.deepEqual(await titles(id), ['Mow the lawn']);
  });

  it('keeps both when the next occurrence has itself been dropped since', async () => {
    const id = await project('Chores');
    const oil = await addTask(id, 'Oil the gate');
    await repeating(oil);
    await skip(oil);
    await drop(await successorId(oil));

    await reopen(oil);

    assert.notEqual(await h.application.task(await successorId(oil)), null);
  });

  it('copies nothing dropped beneath a repeating task into its next occurrence', async () => {
    const id = await project('Monthly review');
    const review = await addTask(id, 'Do the monthly review');
    await addTask(id, 'Check the budget', review);
    const paper = await addTask(id, 'Sort the paperwork', review, 'a1');
    await addTask(id, 'Buy folders', paper);
    await repeating(review);
    await drop(paper);

    await perform(OperationName.completeTask, { taskId: review, completedAt: at });

    assert.deepEqual(await titles(id), ['Do the monthly review', 'Check the budget']);
  });
});

const remove = (taskId: string) => perform(OperationName.deleteTask, { taskId, deletedAt: at });

describe('deleting a task', () => {
  it('hides it and everything beneath it from every view, keeping each deletion in history', async () => {
    const id = await project('Spare room');
    const clear = await addTask(id, 'Clear the spare room');
    const boxes = await addTask(id, 'Sort the boxes', clear);
    const photos = await addTask(id, 'Scan the photos', boxes);
    await perform(OperationName.completeTask, { taskId: photos, completedAt: at });
    await addTask(id, 'Paint the door', null, 'a1');

    assert.equal(await remove(clear), 'applied');

    assert.deepEqual(await titles(id, 'everything'), ['Paint the door']);
    for (const taskId of [clear, boxes, photos]) {
      assert.equal(await h.application.task(taskId), null);
      const last = (await h.application.history(taskId)).at(-1);
      assert.deepEqual([last?.operation, last?.actor.id, last?.changes[0]?.after], ['delete_task', 'owner', { deleted_at: at }]);
    }
    assert.equal(await remove(clear), 'applied');
    assert.equal(await remove(crypto.randomUUID()), 'not_found');
    // Nothing done to it afterwards brings it back or puts new work beneath it.
    assert.equal(await reopen(photos), 'applied');
    assert.equal(await h.application.task(photos), null);
    const child = { taskId: crypto.randomUUID(), projectId: id, parentId: clear, title: 'Buy tape', position: 'a0', createdAt: at };
    assert.equal(await perform(OperationName.createTask, child), 'not_found');
    assert.equal(await perform(OperationName.moveTask, { taskId: clear, projectId: null }), 'not_found');
  });

  it('takes it out of the Inbox, and stops it blocking its parent', async () => {
    const id = await project('Bathroom');
    const tile = await addTask(id, 'Tile the bathroom');
    const grout = await addTask(id, 'Buy grout', tile);
    const loose = crypto.randomUUID();
    await perform(OperationName.createTask, { taskId: loose, projectId: null, title: 'A stray thought', position: null, createdAt: at });

    await remove(grout);
    await remove(loose);

    assert.deepEqual((await state(tile))?.unavailable, []);
    assert.equal((await h.application.inbox()).some((entry) => entry.id === loose), false);
  });

  it('ends a repeat, and is not asked about when the occurrence before it is reopened', async () => {
    const id = await project('Chores');
    const dust = await addTask(id, 'Dust the shelves');
    await repeating(dust);
    await perform(OperationName.completeTask, { taskId: dust, completedAt: at });
    await remove(await successorId(dust));

    await reopen(dust);
    await perform(OperationName.completeTask, { taskId: dust, completedAt: at });

    assert.deepEqual(await titles(id), []);
  });
});

const status = async (projectId: string) => {
  const find = (nodes: Awaited<ReturnType<Harness['application']['organisation']>>): string | undefined =>
    nodes.flatMap((node) => (node.type === 'folder' ? (find(node.children) ?? []) : node.id === projectId ? node.status : []))[0];
  return find(await h.application.organisation());
};

describe('dropping a project', () => {
  const dropProject = (projectId: string) => perform(OperationName.dropProject, { projectId, droppedAt: at });
  const restore = (projectId: string) => perform(OperationName.reopenProject, { projectId });

  it('counts its tasks as dropped while it is, and restoring it brings them back, still paused if it was', async () => {
    const id = await project('Learn Welsh', 'single_actions');
    const book = await addTask(id, 'Order a course book');
    const done = await addTask(id, 'Find a tutor', null, 'a1');
    await perform(OperationName.completeTask, { taskId: done, completedAt: '2026-11-13T12:00:00.000Z' });
    await perform(OperationName.pauseProject, { projectId: id });

    assert.equal(await dropProject(id), 'applied');

    assert.equal(await status(id), 'dropped');
    assert.deepEqual(await state(book), { droppedAt: at, completedAt: null, unavailable: ['dropped'] });
    assert.deepEqual(await h.application.projects([id]), []);
    assert.deepEqual(await titles(id, 'everything'), ['Order a course book', 'Find a tutor']);
    assert.equal(await perform(OperationName.createTask, { taskId: crypto.randomUUID(), projectId: id, title: 'Revise', position: 'a5', createdAt: at }), 'project_dropped');

    assert.equal(await restore(id), 'applied');

    assert.equal(await status(id), 'paused');
    assert.deepEqual((await state(book))?.unavailable, ['paused']);
  });

  it('is restored by restoring a task inside it', async () => {
    const id = await project('Restore a boat');
    const hull = await addTask(id, 'Patch the hull');
    await dropProject(id);

    assert.equal(await reopen(hull), 'applied');

    assert.equal(await status(id), 'active');
    assert.deepEqual((await state(hull))?.unavailable, []);
  });

  it('refuses a task moved into it, or put beneath one of its tasks', async () => {
    const id = await project('Shelved');
    const kept = await addTask(id, 'Kept for later');
    const loose = await addTask(await project('Elsewhere'), 'Something else');
    await dropProject(id);

    assert.equal(await perform(OperationName.moveTask, { taskId: loose, projectId: id, position: 'a1' }), 'project_dropped');
    assert.equal(await perform(OperationName.createTask, { taskId: crypto.randomUUID(), projectId: id, parentId: kept, title: 'x', position: 'a0', createdAt: at }), 'project_dropped');
    assert.equal(await dropProject(crypto.randomUUID()), 'not_found');
  });
});

describe('completing a project', () => {
  const completeProject = (projectId: string) => perform(OperationName.completeProject, { projectId, completedAt: at });

  it('completes its unfinished tasks with it, ending their repeats and leaving dropped ones dropped', async () => {
    const id = await project('Wedding speech');
    const draft = await addTask(id, 'Write a draft');
    const anecdote = await addTask(id, 'Find an anecdote', draft);
    const joke = await addTask(id, 'Write a joke', null, 'a1');
    const practise = await addTask(id, 'Practise monthly', null, 'a2');
    await repeating(practise);
    await drop(joke, '2026-11-13T12:00:00.000Z');

    assert.equal(await completeProject(id), 'applied');

    assert.equal(await status(id), 'completed');
    assert.deepEqual(await Promise.all([draft, anecdote, practise, joke].map(completedAt)), [at, at, at, null]);
    assert.equal(await h.application.task(await successorId(practise)), null);
    assert.deepEqual(await h.application.projects([id]), []);
    assert.deepEqual(await titles(id, 'everything'), ['Write a draft', 'Find an anecdote', 'Write a joke', 'Practise monthly']);
    assert.equal((await h.application.history(anecdote)).at(-1)?.operation, 'complete_project');
    assert.equal(await perform(OperationName.createTask, { taskId: crypto.randomUUID(), projectId: id, title: 'x', position: 'a5', createdAt: at }), 'project_completed');

    // Reopening the project leaves its tasks as completing it left them.
    assert.equal(await perform(OperationName.reopenProject, { projectId: id }), 'applied');
    assert.equal(await status(id), 'active');
    assert.equal(await completedAt(draft), at);
    assert.deepEqual(await titles(id), []);
  });

  it('is undone for the project too by reopening a task in it', async () => {
    const id = await project('Tax return');
    const file = await addTask(id, 'File the return');
    await completeProject(id);

    assert.equal(await reopen(file), 'applied');

    assert.equal(await status(id), 'active');
    assert.deepEqual(await titles(id), ['File the return']);
  });

  it('is refused for a single-action list, which can still be dropped', async () => {
    const id = await project('Odds and ends', 'single_actions');

    assert.equal(await completeProject(id), 'never_completed');
    assert.equal(await perform(OperationName.dropProject, { projectId: id, droppedAt: at }), 'applied');
    assert.equal(await status(id), 'dropped');
    assert.equal(await completeProject(crypto.randomUUID()), 'not_found');
  });
});

describe('deleting a project', () => {
  const deleteProject = (projectId: string) => perform(OperationName.deleteProject, { projectId, deletedAt: at });

  it('hides it and its tasks from every view, keeping the deletion in their history', async () => {
    const id = await project('Abandoned plan', 'single_actions');
    const parent = await addTask(id, 'A step');
    const child = await addTask(id, 'A step before it', parent);

    assert.equal(await deleteProject(id), 'applied');

    assert.equal(await status(id), undefined);
    assert.deepEqual(await h.application.projects([id], 'everything'), []);
    assert.deepEqual(await Promise.all([parent, child].map((taskId) => h.application.task(taskId))), [null, null]);
    for (const recordId of [id, parent, child]) assert.equal((await h.application.history(recordId)).at(-1)?.operation, 'delete_project');
    assert.equal(await deleteProject(id), 'applied');
    assert.equal(await perform(OperationName.createTask, { taskId: crypto.randomUUID(), projectId: id, title: 'x', position: 'a5', createdAt: at }), 'not_found');
    assert.equal(await deleteProject(crypto.randomUUID()), 'not_found');
  });
});

async function folder(name: string, parentId: string | null = null) {
  const folderId = crypto.randomUUID();
  assert.equal(await perform(OperationName.createFolder, { folderId, name, parentId, position: 'a0' }), 'applied');
  return folderId;
}

describe('deleting a folder', () => {
  const deleteFolder = (folderId: string) => perform(OperationName.deleteFolder, { folderId, deletedAt: at });
  const listed = async (folderId: string) => JSON.stringify(await h.application.organisation()).includes(folderId);

  it('is refused while it holds anything, even a completed project, until that is moved or deleted', async () => {
    const outer = await folder('Old house');
    const inner = await folder('Repairs', outer);
    const done = await project('Fix the roof', 'project', inner);
    await perform(OperationName.completeProject, { projectId: done, completedAt: at });

    assert.equal(await deleteFolder(outer), 'folder_not_empty');
    assert.equal(await deleteFolder(inner), 'folder_not_empty');
    assert.equal(await listed(inner), true);

    await perform(OperationName.deleteProject, { projectId: done, deletedAt: at });
    assert.equal(await deleteFolder(inner), 'applied');
    assert.equal(await deleteFolder(outer), 'applied');

    assert.equal(await listed(outer), false);
    const last = (await h.application.history(outer)).at(-1);
    assert.deepEqual([last?.operation, last?.changes[0]?.after], ['delete_folder', { deleted_at: at }]);
    assert.equal(await deleteFolder(outer), 'applied');
    assert.equal(await deleteFolder(crypto.randomUUID()), 'not_found');
  });

  it('stops being designated, and takes nothing new', async () => {
    const work = await folder('Old job');
    await perform(OperationName.designateFolder, { scope: 'work', folderId: work });

    await deleteFolder(work);

    assert.equal((await h.application.settings()).folders.work, null);
    assert.equal(await perform(OperationName.createProject, { projectId: crypto.randomUUID(), name: 'x', kind: 'project', folderId: work, position: 'a0' }), 'not_found');
    assert.equal(await perform(OperationName.createFolder, { folderId: crypto.randomUUID(), name: 'x', parentId: work, position: 'a0' }), 'not_found');
    assert.equal(await perform(OperationName.designateFolder, { scope: 'work', folderId: work }), 'not_found');
  });
});

describe('deleting a tag', () => {
  const tag = async (name: string, parentId: string | null = null) => {
    const tagId = crypto.randomUUID();
    assert.equal(await perform(OperationName.createTag, { tagId, name, parentId, position: 'a0' }), 'applied');
    return tagId;
  };
  const link = async (taskId: string, tagId: string) => perform(OperationName.tagTask, { taskTagId: crypto.randomUUID(), taskId, tagId });
  const deleteTag = (tagId: string) => perform(OperationName.deleteTag, { tagId, deletedAt: at });

  it('takes it and the tags beneath it off their tasks, which stay, with the removal in each one’s history', async () => {
    const people = await tag('People');
    const club = await tag('Club', people);
    const sam = await tag('Sam', club);
    const calls = await tag('Calls');
    await perform(OperationName.designatePeopleTag, { tagId: club });
    const id = await project('Club night');
    const ring = await addTask(id, 'Ring about the hall');
    const ask = await addTask(id, 'Ask about the keys', null, 'a1');
    await link(ring, sam);
    await link(ring, calls);
    await link(ask, sam);

    assert.equal(await deleteTag(people), 'applied');

    assert.equal(JSON.stringify(await h.application.tags()).includes(sam), false);
    assert.equal(JSON.stringify(await h.application.tags()).includes(calls), true);
    assert.deepEqual((await h.application.task(ring))?.tags.map((t) => t.id), [calls]);
    assert.deepEqual((await h.application.task(ask))?.tags, []);
    assert.equal((await h.application.inbox()).some((entry) => entry.id === ask), true);
    assert.equal((await h.application.settings()).peopleTagId, null);
    const removal = (await h.application.history(ask)).at(-1);
    assert.deepEqual([removal?.operation, removal?.changes.map((c) => [c.entity, c.kind])], ['delete_tag', [['task_tag', 'delete']]]);
    assert.equal((await h.application.history(sam)).at(-1)?.operation, 'delete_tag');
    assert.equal(await link(ring, sam), 'not_found');
    assert.equal(await perform(OperationName.createTag, { tagId: crypto.randomUUID(), name: 'x', parentId: club, position: 'a0' }), 'not_found');
    assert.equal(await deleteTag(people), 'applied');
    assert.equal(await deleteTag(crypto.randomUUID()), 'not_found');
  });

  it('keeps a task added under it on another device, without the tag', async () => {
    const [gone, kept] = [await tag('Phone'), await tag('Errands')];
    await deleteTag(gone);
    const taskId = crypto.randomUUID();
    const tags = [gone, kept].map((tagId) => ({ taskTagId: crypto.randomUUID(), tagId }));

    const outcome = await perform(OperationName.createTask, { taskId, projectId: null, title: 'Call the plumber', position: null, createdAt: at, tags });

    assert.equal(outcome, 'applied');
    assert.deepEqual((await h.application.task(taskId))?.tags.map((t) => t.id), [kept]);
    assert.equal((await h.application.inbox()).some((entry) => entry.id === taskId), true);
  });
});
