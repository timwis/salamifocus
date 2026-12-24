import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeActor, describeChanges, summariseEntry, type ChangeView, type HistoryEntry } from './history.ts';
import { OperationName } from './operations.ts';

const now = new Date('2026-12-24T12:00:00.000Z');
const task = 'task-id';

const change = (kind: ChangeView['kind'], before: ChangeView['before'], after: ChangeView['after'], entity = 'task', entityId = task): ChangeView => ({ entity, entityId, kind, before, after });

const entry = (operation: string, changes: ChangeView[], names: Record<string, string> = {}): HistoryEntry => ({
  opId: 'op',
  operation,
  actor: { type: 'user', id: 'owner' },
  source: 'web',
  performedAt: now.toISOString(),
  recordedAt: now.toISOString(),
  changes,
  names,
});

test('a change shows its values before and after, naming what they refer to', () => {
  const moved = entry(
    OperationName.moveTask,
    [change('update', { project_id: null, parent_id: 'p', position: null }, { project_id: 'a', parent_id: null, position: 'a0' })],
    { a: 'Redecorate', p: 'Buy paint' },
  );
  assert.equal(summariseEntry(task, moved), 'Moved');
  assert.deepEqual(describeChanges(moved, now), [
    { label: 'Project', before: 'none', after: 'Redecorate' },
    { label: 'Beneath', before: 'Buy paint', after: 'none' },
  ]);
});

test('dates, flags, repeats and completion are in words', () => {
  const details = (before: ChangeView['before'], after: ChangeView['after']) => describeChanges(entry(OperationName.renameTask, [change('update', before, after)]), now);
  assert.deepEqual(details({ defer_until: null }, { defer_until: '2027-01-04T00:00:00.000Z' }), [{ label: 'Defer until', before: 'none', after: 'Mon 4 Jan 2027' }]);
  assert.deepEqual(details({ due_at: '2026-12-25T17:00:00.000Z' }, { due_at: null }), [{ label: 'Due', before: 'Fri 25 Dec', after: 'none' }]);
  assert.deepEqual(details({ flagged: false }, { flagged: true }), [{ label: 'Flagged', before: 'no', after: 'yes' }]);
  assert.deepEqual(details({ repeat_mode: null }, { repeat_mode: 'after_completion' }), [{ label: 'Repeats', before: 'no', after: 'monthly after completion' }]);
  assert.deepEqual(details({ completed_at: '2026-12-23T09:30:00.000Z' }, { completed_at: null }), [{ label: 'Completed', before: 'Wed 23 Dec 09:30', after: 'no' }]);
  assert.deepEqual(details({ note: '' }, { note: 'Two tins' }), [{ label: 'Note', before: 'none', after: 'Two tins' }]);
});

test('a new item shows only what it was given', () => {
  const created = entry(
    OperationName.createTask,
    [
      change('create', null, { note: '', due_at: '2026-12-25T17:00:00.000Z', title: 'Buy paint', position: null, created_at: now.toISOString(), project_id: null }),
      change('create', null, { task_id: task, tag_id: 't' }, 'task_tag', 'link'),
    ],
    { t: 'Errands' },
  );
  assert.equal(summariseEntry(task, created), 'Created');
  assert.deepEqual(describeChanges(created, now), [
    { label: 'Title', after: 'Buy paint' },
    { label: 'Due', after: 'Fri 25 Dec' },
    { label: 'Tag', after: 'Errands' },
  ]);
});

test('a capture leaves its words to the original capture, and a transcript is shown with the title it gave', () => {
  const captured = entry(OperationName.captureText, [change('create', null, { title: 'Paint' }), change('create', null, { text: ' paint', task_id: task }, 'capture', 'c')]);
  assert.deepEqual(describeChanges(captured, now), [{ label: 'Title', after: 'Paint' }]);
  const transcribed = entry(OperationName.transcribeRecording, [
    change('create', null, { text: 'Buy paint.', transcribed_at: now.toISOString() }, 'transcription', 'c'),
    change('update', { title: 'Voice capture' }, { title: 'Buy paint.' }),
  ]);
  assert.deepEqual(describeChanges(transcribed, now), [
    { label: 'Transcript', after: 'Buy paint.' },
    { label: 'Title', before: 'Voice capture', after: 'Buy paint.' },
  ]);
});

test('an operation on something else says what it did to this item', () => {
  const next = entry(OperationName.completeTask, [change('create', null, { title: 'Pay rent' })]);
  assert.equal(summariseEntry(task, next), 'Created as the next occurrence');
  const untagged = entry(OperationName.deleteTag, [change('delete', { task_id: task, tag_id: 't' }, null, 'task_tag', 'link')], { t: 'Errands' });
  assert.equal(summariseEntry(task, untagged), 'Tag deleted');
  assert.deepEqual(describeChanges(untagged, now), [{ label: 'Tag', before: 'Errands', after: 'removed' }]);
});

test('an operation or column from a newer server is still shown', () => {
  const unknown = entry('estimate_task', [change('update', { estimated_minutes: null }, { estimated_minutes: 30 })]);
  assert.equal(summariseEntry(task, unknown), 'Estimate task');
  assert.deepEqual(describeChanges(unknown, now), [{ label: 'Estimated minutes', before: 'none', after: '30' }]);
});

test('who made a change includes what they made it on', () => {
  const by = (source: string | null) => describeActor({ source });
  assert.deepEqual([null, 'web', 'android', 'transcription', 'tablet'].map(by), ['You', 'You, on the desktop', 'You, on the phone', 'Automatic transcription', 'You, through tablet']);
});
