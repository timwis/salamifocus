import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameBasedId, nextOccurrence, planSuccessor, RepeatMode, successorId, successorUntouched, upcomingOccurrences, type CurrentTask, type OccurrenceTask, type RepeatingDates } from './recurrence.ts';

const london = 'Europe/London';

function next(task: Partial<RepeatingDates>, completedAt: string) {
  const { deferUntil, dueAt, repeatDay } = nextOccurrence(
    { deferUntil: null, dueAt: null, repeatMode: RepeatMode.fixed, repeatTimeZone: london, repeatDay: null, ...task },
    completedAt,
  );
  return { deferUntil, dueAt, repeatDay };
}

test('a fixed schedule keeps its day however late the occurrence is completed', () => {
  const rent = { dueAt: '2026-11-15T17:00:00.000Z' };
  assert.deepEqual(next(rent, '2026-11-14T10:00:00.000Z'), { deferUntil: null, dueAt: '2026-12-15T17:00:00.000Z', repeatDay: 15 });
  assert.deepEqual(next(rent, '2026-11-20T10:00:00.000Z').dueAt, '2026-12-15T17:00:00.000Z');
  // Completed early, it still moves on a month.
  assert.deepEqual(next(rent, '2026-10-01T10:00:00.000Z').dueAt, '2026-12-15T17:00:00.000Z');
});

test('missed months on a fixed schedule are skipped, not owed', () => {
  const rent = { dueAt: '2026-11-15T17:00:00.000Z' };
  // November's, completed in late January: the next is February's.
  assert.equal(next(rent, '2027-01-20T10:00:00.000Z').dueAt, '2027-02-15T17:00:00.000Z');
  // Completed before January's is due, January's is next.
  assert.equal(next(rent, '2027-01-15T16:00:00.000Z').dueAt, '2027-01-15T17:00:00.000Z');
});

test('a day a month does not have is its last day, and later months go back to the day', () => {
  const first = next({ dueAt: '2027-01-31T17:00:00.000Z' }, '2027-01-30T10:00:00.000Z');
  assert.deepEqual(first, { deferUntil: null, dueAt: '2027-02-28T17:00:00.000Z', repeatDay: 31 });
  const second = next({ dueAt: first.dueAt, repeatDay: first.repeatDay }, '2027-02-27T10:00:00.000Z');
  assert.equal(second.dueAt, '2027-03-31T16:00:00.000Z'); // 17:00 British Summer Time
  // Moving the date by hand makes its new day the schedule's.
  assert.deepEqual(next({ dueAt: '2027-03-15T17:00:00.000Z', repeatDay: 31 }, '2027-03-14T10:00:00.000Z').repeatDay, 15);
});

test('after completion, the next occurrence is a month after the day it was done, at the same time', () => {
  const haircut = { deferUntil: '2026-11-01T00:00:00.000Z', repeatMode: RepeatMode.afterCompletion };
  assert.deepEqual(next(haircut, '2026-11-10T15:30:00.000Z'), { deferUntil: '2026-12-10T00:00:00.000Z', dueAt: null, repeatDay: null });
  assert.equal(next(haircut, '2027-01-31T09:00:00.000Z').deferUntil, '2027-02-28T00:00:00.000Z');
});

test('the other date keeps its spacing and time of day, through a change of the clocks', () => {
  const bill = { deferUntil: '2027-02-25T00:00:00.000Z', dueAt: '2027-03-01T17:00:00.000Z' };
  assert.deepEqual(next(bill, '2027-02-28T10:00:00.000Z'), {
    deferUntil: '2027-03-28T00:00:00.000Z', // the clocks go forward at 01:00 that day
    dueAt: '2027-04-01T16:00:00.000Z', // 17:00 British Summer Time
    repeatDay: 1,
  });
});

test('a time the clocks skip is read with the offset from before, and one that comes twice is the first, in any zone', () => {
  const defers = (deferUntil: string, repeatTimeZone: string) => next({ deferUntil, repeatTimeZone }, deferUntil).deferUntil;
  // 01:30 on 28 Mar in London and 02:30 on 14 Mar in New York do not exist: an hour later by the clock.
  assert.equal(defers('2027-02-28T01:30:00.000Z', london), '2027-03-28T01:30:00.000Z');
  assert.equal(defers('2027-02-14T07:30:00.000Z', 'America/New_York'), '2027-03-14T07:30:00.000Z');
  // 01:30 comes twice on 31 Oct in London and on 7 Nov in New York, first in summer time.
  assert.equal(next({ deferUntil: '2027-08-31T00:30:00.000Z' }, '2027-10-01T09:00:00.000Z').deferUntil, '2027-10-31T00:30:00.000Z');
  assert.equal(defers('2027-10-07T05:30:00.000Z', 'America/New_York'), '2027-11-07T05:30:00.000Z');
});

test('dates are counted in the rule’s own time zone', () => {
  // Midnight on 1 Dec in Auckland is still 30 Nov in UTC.
  const task = { deferUntil: '2026-11-30T11:00:00.000Z', repeatTimeZone: 'Pacific/Auckland' };
  assert.equal(next(task, '2026-12-01T00:00:00.000Z').deferUntil, '2026-12-31T11:00:00.000Z');
});

test('with no dates, the next occurrence is deferred until a month after it was done', () => {
  assert.deepEqual(next({}, '2026-11-10T15:30:00.000Z'), { deferUntil: '2026-12-10T00:00:00.000Z', dueAt: null, repeatDay: null });
});

test('a fixed schedule shows where it goes next, from the occurrence after one completed now', () => {
  const rule = { repeatMode: RepeatMode.fixed, repeatTimeZone: london, repeatDay: null };
  const statement = { ...rule, deferUntil: '2027-01-24T00:00:00.000Z', dueAt: '2027-01-31T17:00:00.000Z' };
  assert.deepEqual(
    upcomingOccurrences(statement, '2027-01-30T10:00:00.000Z', 3).map((o) => [o.deferUntil, o.dueAt]),
    [
      ['2027-02-21T00:00:00.000Z', '2027-02-28T17:00:00.000Z'],
      ['2027-03-24T00:00:00.000Z', '2027-03-31T16:00:00.000Z'],
      ['2027-04-22T23:00:00.000Z', '2027-04-30T16:00:00.000Z'], // British Summer Time
    ],
  );
  // A month after completion depends on when each is done, so only the next one is known.
  const haircut = { ...rule, repeatMode: RepeatMode.afterCompletion, deferUntil: null, dueAt: null };
  assert.deepEqual(upcomingOccurrences(haircut, '2026-11-22T10:00:00.000Z', 3).map((o) => o.deferUntil), ['2026-12-22T00:00:00.000Z']);
});

test('name-based ids are UUIDs, the same for the same name', async () => {
  const id = await nameBasedId('successor:x');
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(await nameBasedId('successor:x'), id);
  assert.notEqual(await nameBasedId('successor:y'), id);
});

const task = (id: string, fields: Partial<OccurrenceTask> = {}): OccurrenceTask => ({
  id,
  title: id,
  note: '',
  projectId: 'house',
  parentId: null,
  position: 'a0',
  deferUntil: null,
  dueAt: null,
  repeatMode: null,
  repeatTimeZone: null,
  repeatDay: null,
  tagIds: [],
  ...fields,
});

test('a successor copies the task and, unfinished, the tasks beneath it, with their dates moved on', async () => {
  const filters = { ...task('filters', { dueAt: '2026-11-15T17:00:00.000Z', tagIds: ['home'] }), repeatMode: RepeatMode.fixed, repeatTimeZone: london };
  const buy = task('buy', { parentId: 'filters', position: 'a1', deferUntil: '2026-11-10T00:00:00.000Z', tagIds: ['errands'] });
  const fit = task('fit', { parentId: 'filters', position: 'a0' });
  const plan = await planSuccessor(filters, [buy, fit], '2026-11-15T09:00:00.000Z', 'a0V');

  assert.deepEqual(
    plan.map((t) => [t.title, t.parentId && plan.find((p) => p.id === t.parentId)?.title, t.position, t.deferUntil, t.dueAt, t.tags.map((l) => l.tagId)]),
    [
      ['filters', null, 'a0V', null, '2026-12-15T17:00:00.000Z', ['home']],
      ['fit', 'filters', 'a0', null, null, []],
      ['buy', 'filters', 'a1', '2026-12-10T00:00:00.000Z', null, ['errands']],
    ],
  );
  assert.deepEqual(await planSuccessor(filters, [fit, buy], '2026-11-15T09:00:00.000Z', 'a0V'), plan);

  const current = plan.map(({ tags, createdAt, ...t }): CurrentTask => ({ ...t, completedAt: null, droppedAt: null, deletedAt: null, flagged: 0, tagIds: tags.map((l) => l.tagId) }));
  assert.equal(successorUntouched(plan, current), true);
  assert.equal(successorUntouched(plan, current.map((t, i) => (i === 0 ? { ...t, position: 'a5' } : t))), true);
  assert.equal(successorUntouched(plan, current.map((t, i) => (i === 0 ? { ...t, title: 'Change the filters' } : t))), false);
  assert.equal(successorUntouched(plan, current.map((t, i) => (i === 2 ? { ...t, completedAt: '2026-11-16T09:00:00.000Z' } : t))), false);
  assert.equal(successorUntouched(plan, [...current, { ...current[1]!, id: 'added' }]), false);
});

test('a repeating task beneath a repeating one is copied once, as its latest occurrence', async () => {
  const service = { ...task('service', { dueAt: '2026-11-30T17:00:00.000Z' }), repeatMode: RepeatMode.fixed, repeatTimeZone: london };
  const rule = { repeatMode: RepeatMode.fixed, repeatTimeZone: london };
  const tyres = task('tyres', { ...rule, parentId: 'service', position: 'a0', dueAt: '2026-10-20T17:00:00.000Z' });
  const tyresNovember = task(await successorId('tyres'), { ...rule, parentId: 'service', position: 'a0V', dueAt: '2026-11-20T17:00:00.000Z' });
  const tyresDecember = task(await successorId(tyresNovember.id), { ...rule, parentId: 'service', position: 'a0l', dueAt: '2026-12-20T17:00:00.000Z' });
  const plan = await planSuccessor(service, [tyres, tyresNovember, tyresDecember], '2026-11-29T09:00:00.000Z', 'a1');

  assert.deepEqual(
    plan.map((t) => [t.title, t.dueAt]),
    [
      ['service', '2026-12-30T17:00:00.000Z'],
      [tyresDecember.id, '2027-01-19T17:00:00.000Z'], // Moved on as many days as the task it is beneath.
    ],
  );
});
