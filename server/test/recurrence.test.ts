import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { OperationName, RepeatMode, successorId, Visibility } from '@salamifocus/domain';
import { createHarness, request, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await createHarness();
});
after(() => h.close());

async function perform(name: string, args: Record<string, unknown>) {
  const result = await h.application.execute(request(name, args));
  return result.outcome === 'applied' ? 'applied' : result.code;
}

async function project(name: string) {
  const projectId = crypto.randomUUID();
  assert.equal(await perform(OperationName.createProject, { projectId, name, kind: 'project', folderId: null, position: 'a0' }), 'applied');
  return projectId;
}

async function addTask(projectId: string, title: string, options: { parentId?: string; position?: string; tags?: string[] } = {}) {
  const taskId = crypto.randomUUID();
  const tags = (options.tags ?? []).map((tagId) => ({ taskTagId: crypto.randomUUID(), tagId }));
  const args = { taskId, projectId, parentId: options.parentId ?? null, title, position: options.position ?? 'a0', createdAt: '2026-11-13T10:00:00.000Z', tags };
  assert.equal(await perform(OperationName.createTask, args), 'applied');
  return taskId;
}

async function tag(name: string) {
  const tagId = crypto.randomUUID();
  assert.equal(await perform(OperationName.createTag, { tagId, name, parentId: null, position: 'a0' }), 'applied');
  return tagId;
}

const repeat = (taskId: string, mode: RepeatMode | null, timeZone: string | null = 'Europe/London') =>
  perform(OperationName.setTaskRepeat, { taskId, mode, timeZone });
const complete = (taskId: string, completedAt: string) => perform(OperationName.completeTask, { taskId, completedAt });

describe('monthly recurrence', () => {
  it('completing a task on a fixed schedule creates the next occurrence on its day, however late it is done', async () => {
    const home = await project('Home admin');
    const [bills, flat] = [await tag('Bills'), await tag('Flat')];
    const rent = await addTask(home, 'Pay the rent', { tags: [bills, flat] });
    await perform(OperationName.editTaskNote, { taskId: rent, note: 'Sort code 00-00-00' });
    await perform(OperationName.setTaskDue, { taskId: rent, dueAt: '2026-11-15T17:00:00.000Z' });
    await perform(OperationName.deferTask, { taskId: rent, deferUntil: '2026-11-12T00:00:00.000Z' });
    await perform(OperationName.flagTask, { taskId: rent });
    assert.equal(await repeat(rent, RepeatMode.fixed), 'applied');

    assert.equal(await complete(rent, '2026-11-18T09:30:00.000Z'), 'applied');

    const next = await h.application.task(await successorId(rent));
    assert.deepEqual(
      next && [next.title, next.note, next.projectId, next.dueAt, next.deferUntil, next.flagged, next.completedAt, next.repeat, next.tags.map((t) => t.name).sort()],
      ['Pay the rent', 'Sort code 00-00-00', home, '2026-12-15T17:00:00.000Z', '2026-12-12T00:00:00.000Z', false, null, { mode: 'fixed', timeZone: 'Europe/London', day: 15 }, ['Bills', 'Flat']],
    );
    // The completed occurrence stays under Everything, with when it was done, and the next one follows it.
    const [everything] = await h.application.projects([home], Visibility.everything);
    assert.deepEqual(
      everything?.tasks.map((t) => [t.id, t.completedAt]),
      [
        [rent, '2026-11-18T09:30:00.000Z'],
        [next?.id, null],
      ],
    );
    const [remaining] = await h.application.projects([home]);
    assert.deepEqual(remaining?.tasks.map((t) => t.id), [next?.id]);
  });

  it('completing a task that repeats after completion counts a month from the day it was done', async () => {
    const personal = await project('Personal');
    const haircut = await addTask(personal, 'Get a haircut');
    await perform(OperationName.deferTask, { taskId: haircut, deferUntil: '2026-11-01T00:00:00.000Z' });
    assert.equal(await repeat(haircut, RepeatMode.afterCompletion), 'applied');

    await complete(haircut, '2026-11-20T15:00:00.000Z');

    const next = await h.application.task(await successorId(haircut));
    assert.deepEqual([next?.deferUntil, next?.dueAt, next?.unavailable], ['2026-12-20T00:00:00.000Z', null, ['deferred']]);
  });

  it('a date the month does not have falls on its last day, and the schedule goes back to it', async () => {
    const home = await project('Home admin');
    const statement = await addTask(home, 'Download the bank statement');
    await perform(OperationName.setTaskDue, { taskId: statement, dueAt: '2027-01-31T17:00:00.000Z' });
    await repeat(statement, RepeatMode.fixed);

    await complete(statement, '2027-01-31T12:00:00.000Z');
    const february = await successorId(statement);
    assert.equal((await h.application.task(february))?.dueAt, '2027-02-28T17:00:00.000Z');
    await complete(february, '2027-02-28T12:00:00.000Z');
    assert.equal((await h.application.task(await successorId(february)))?.dueAt, '2027-03-31T16:00:00.000Z');
  });

  it('a fixed schedule that has missed months takes the next date after completion, with no backlog', async () => {
    const home = await project('Home admin');
    const meter = await addTask(home, 'Read the meter');
    await perform(OperationName.setTaskDue, { taskId: meter, dueAt: '2026-11-15T17:00:00.000Z' });
    await repeat(meter, RepeatMode.fixed);

    await complete(meter, '2027-02-20T09:00:00.000Z');

    const [remaining] = await h.application.projects([home]);
    assert.deepEqual(remaining?.tasks.map((t) => t.dueAt), ['2027-03-15T17:00:00.000Z']);
  });

  it('copies the tasks beneath a repeating task, unfinished, beneath the next occurrence', async () => {
    const car = await project('Car');
    const service = await addTask(car, 'Service the car');
    await perform(OperationName.setTaskDue, { taskId: service, dueAt: '2026-11-30T17:00:00.000Z' });
    const book = await addTask(car, 'Book the garage', { parentId: service, position: 'a0' });
    await addTask(car, 'Check the tyres', { parentId: service, position: 'a5' });
    await complete(book, '2026-11-20T09:00:00.000Z');
    await repeat(service, RepeatMode.fixed);

    await complete(service, '2026-11-29T09:00:00.000Z');

    const [remaining] = await h.application.projects([car]);
    assert.deepEqual(
      remaining?.tasks.map((t) => [t.title, t.depth, t.unavailable]),
      [
        ['Service the car', 1, ['blocked']],
        ['Book the garage', 2, []],
        ['Check the tyres', 2, []],
      ],
    );
  });

  it('copies a repeating task beneath a repeating one once, however many times it has repeated', async () => {
    const car = await project('Car');
    const service = await addTask(car, 'Service the car');
    await perform(OperationName.setTaskDue, { taskId: service, dueAt: '2026-12-31T17:00:00.000Z' });
    await repeat(service, RepeatMode.fixed);
    const tyres = await addTask(car, 'Check the tyres', { parentId: service });
    await perform(OperationName.setTaskDue, { taskId: tyres, dueAt: '2026-10-20T16:00:00.000Z' }); // 17:00 British Summer Time
    await repeat(tyres, RepeatMode.fixed);
    await complete(tyres, '2026-10-20T09:00:00.000Z');
    await complete(await successorId(tyres), '2026-11-20T09:00:00.000Z');

    await complete(service, '2026-12-30T09:00:00.000Z');

    const [remaining] = await h.application.projects([car]);
    assert.deepEqual(
      remaining?.tasks.map((t) => [t.title, t.depth, t.dueAt]),
      [
        ['Service the car', 1, '2027-01-31T17:00:00.000Z'],
        ['Check the tyres', 2, '2027-01-20T17:00:00.000Z'],
      ],
    );
  });

  it('creates one next occurrence when the same occurrence is completed on two devices, or its upload is retried', async () => {
    const home = await project('Home admin');
    const bins = await addTask(home, 'Clean the bins');
    await perform(OperationName.setTaskDue, { taskId: bins, dueAt: '2026-11-20T17:00:00.000Z' });
    await repeat(bins, RepeatMode.fixed);

    const fromPhone = request(OperationName.completeTask, { taskId: bins, completedAt: '2026-11-20T08:00:00.000Z' });
    const fromLaptop = request(OperationName.completeTask, { taskId: bins, completedAt: '2026-11-21T10:00:00.000Z' });
    const results = await Promise.all([h.application.execute(fromPhone), h.application.execute(fromLaptop), h.application.execute(fromPhone)]);

    assert.deepEqual(results.map((r) => r.outcome), ['applied', 'applied', 'applied']);
    const [everything] = await h.application.projects([home], Visibility.everything);
    assert.deepEqual(everything?.tasks.map((t) => t.dueAt), ['2026-11-20T17:00:00.000Z', '2026-12-20T17:00:00.000Z']);
  });

  it('stops repeating, and refuses a rule with no time zone to count its dates in', async () => {
    const home = await project('Home admin');
    const plants = await addTask(home, 'Feed the plants');
    assert.equal(await repeat(plants, RepeatMode.fixed, null), 'invalid_time_zone');
    assert.equal(await repeat(plants, RepeatMode.fixed, 'Middle/Earth'), 'invalid_time_zone');
    assert.equal(await repeat(plants, 'weekly' as RepeatMode), 'invalid_arguments');
    assert.equal(await repeat(plants, RepeatMode.afterCompletion), 'applied');
    assert.equal(await perform(OperationName.setTaskRepeat, { taskId: plants, mode: RepeatMode.fixed }), 'applied');
    assert.deepEqual((await h.application.task(plants))?.repeat, { mode: 'fixed', timeZone: 'Europe/London', day: null });
    assert.equal(await repeat(plants, null), 'applied');
    assert.equal((await h.application.task(plants))?.repeat, null);

    await complete(plants, '2026-11-20T08:00:00.000Z');
    assert.equal(await h.application.task(await successorId(plants)), null);
  });
  it('reopening a completed occurrence takes away its next one, and the copies beneath it, if they are untouched', async () => {
    const home = await project('Home admin');
    const bills = await tag('Bills');
    const rent = await addTask(home, 'Pay the rent', { tags: [bills] });
    await addTask(home, 'Check the statement', { parentId: rent });
    await perform(OperationName.setTaskDue, { taskId: rent, dueAt: '2026-11-15T17:00:00.000Z' });
    await repeat(rent, RepeatMode.fixed);
    await complete(rent, '2026-11-15T09:00:00.000Z');
    const next = await successorId(rent);
    // Moving it among its siblings does not count as working on it.
    await perform(OperationName.reorderTask, { taskId: next, position: 'Zz' });

    assert.equal(await perform(OperationName.reopenTask, { taskId: rent }), 'applied');

    assert.equal(await h.application.task(next), null);
    const [everything] = await h.application.projects([home], Visibility.everything);
    assert.deepEqual(
      everything?.tasks.map((t) => [t.title, t.completedAt]),
      [
        ['Pay the rent', null],
        // Completed with it, which reopening it does not take back.
        ['Check the statement', '2026-11-15T09:00:00.000Z'],
      ],
    );
    const removal = (await h.application.history(next)).at(-1);
    assert.deepEqual([removal?.operation, removal?.changes.map((c) => c.kind)], [OperationName.reopenTask, ['delete', 'delete']]);

    // Completing it again creates the next occurrence afresh.
    await complete(rent, '2026-11-16T09:00:00.000Z');
    assert.equal((await h.application.task(next))?.dueAt, '2026-12-15T17:00:00.000Z');
  });

  it('reopening a repeating task beneath a completed repeating one keeps an occurrence completed along with that one', async () => {
    const car = await project('Car');
    const service = await addTask(car, 'Service the car');
    await perform(OperationName.setTaskDue, { taskId: service, dueAt: '2026-11-30T17:00:00.000Z' });
    await repeat(service, RepeatMode.fixed);
    const tyres = await addTask(car, 'Check the tyres', { parentId: service });
    await perform(OperationName.setTaskDue, { taskId: tyres, dueAt: '2026-11-20T17:00:00.000Z' });
    await repeat(tyres, RepeatMode.fixed);
    await complete(tyres, '2026-11-20T09:00:00.000Z');
    // December's tyre check is done ahead of time, so the service can be completed.
    await complete(await successorId(tyres), '2026-11-21T09:00:00.000Z');
    await complete(service, '2026-11-30T09:00:00.000Z');

    assert.equal(await perform(OperationName.reopenTask, { taskId: await successorId(tyres) }), 'applied');

    const [everything] = await h.application.projects([car], Visibility.everything);
    assert.deepEqual(
      everything?.tasks.map((t) => [t.title, t.depth, t.completedAt]),
      [
        ['Service the car', 1, null],
        ['Check the tyres', 2, '2026-11-20T09:00:00.000Z'],
        ['Check the tyres', 2, null],
        // January's was completed with the service, so it is no longer untouched; the service's next occurrence was.
        ['Check the tyres', 2, '2026-11-30T09:00:00.000Z'],
      ],
    );
  });

  it('keeps both occurrences when the next one has been changed since, and creates no second one later', async () => {
    const home = await project('Home admin');
    const rent = await addTask(home, 'Pay the rent');
    await perform(OperationName.setTaskDue, { taskId: rent, dueAt: '2026-11-15T17:00:00.000Z' });
    await repeat(rent, RepeatMode.fixed);
    await complete(rent, '2026-11-15T09:00:00.000Z');
    const next = await successorId(rent);
    await perform(OperationName.editTaskNote, { taskId: next, note: 'The rent goes up this month' });

    assert.equal(await perform(OperationName.reopenTask, { taskId: rent }), 'applied');
    const [remaining] = await h.application.projects([home]);
    assert.deepEqual(remaining?.tasks.map((t) => [t.id, t.note]), [[rent, ''], [next, 'The rent goes up this month']]);

    await complete(rent, '2026-11-16T09:00:00.000Z');
    const [after] = await h.application.projects([home]);
    assert.deepEqual(after?.tasks.map((t) => t.id), [next]);
  });
});
