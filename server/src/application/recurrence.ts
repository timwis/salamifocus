import {
  isTimeZone,
  OperationName,
  planSuccessor,
  positionBetween,
  repeatModes,
  successorId,
  successorUntouched,
  type CurrentTask,
  type OccurrenceTask,
  type PlannedTask,
  type RepeatMode,
} from '@salamifocus/domain';
import * as args from './arguments.ts';
import type { Mutations, Row } from './mutations.ts';
import type { OperationDefinition } from './operations.ts';
import { Rejection } from './rejection.ts';

export interface SetTaskRepeatArgs {
  taskId: string;
  /** How it repeats, null to stop it repeating, or undefined to keep how it repeats (moving it to a new time zone). */
  mode: RepeatMode | null | undefined;
  /** The device's time zone, which the next dates are worked out in, or undefined to keep the one the rule has. */
  timeZone: string | null | undefined;
}

/** Makes a task repeat monthly, on its schedule or a month after completion, or stops it repeating. */
export const setTaskRepeat: OperationDefinition<SetTaskRepeatArgs> = {
  name: OperationName.setTaskRepeat,
  parse(input) {
    const a = args.record(input);
    const { mode } = a;
    if (mode !== undefined && mode !== null && !repeatModes.includes(mode as RepeatMode)) {
      throw new Rejection('invalid_arguments', `mode must be one of ${repeatModes.join(', ')}, or null.`);
    }
    const timeZone = a.timeZone === undefined || a.timeZone === null ? a.timeZone : args.text(a, 'timeZone');
    return { taskId: args.uuid(a, 'taskId'), mode: mode as RepeatMode | null | undefined, timeZone };
  },
  async apply(mutations, { taskId, mode, timeZone }) {
    const task = await mutations.read('task', taskId);
    if (!task) throw new Rejection('not_found', 'That task no longer exists.');
    const next = mode === undefined ? (task.repeat_mode as RepeatMode | null) : mode;
    if (next === null) {
      await mutations.update('task', taskId, { repeat_mode: null, repeat_time_zone: null, repeat_day: null });
      return;
    }
    const zone = timeZone === undefined ? (task.repeat_time_zone as string | null) : timeZone;
    if (!zone || !isTimeZone(zone)) throw new Rejection('invalid_time_zone', 'A repeating task needs the time zone its dates are counted in.');
    await mutations.update('task', taskId, { repeat_mode: next, repeat_time_zone: zone });
  },
};

const occurrenceOf = (row: Row, tagIds: string[]): OccurrenceTask => ({
  id: row.id as string,
  title: row.title as string,
  note: row.note as string | null,
  projectId: row.project_id as string | null,
  parentId: row.parent_id as string | null,
  position: row.position as string | null,
  deferUntil: row.defer_until as string | null,
  dueAt: row.due_at as string | null,
  repeatMode: row.repeat_mode as RepeatMode | null,
  repeatTimeZone: row.repeat_time_zone as string | null,
  repeatDay: row.repeat_day as number | null,
  tagIds,
});

const tagIdsOf = async (mutations: Mutations, taskId: string) =>
  (await mutations.list('task_tag', { column: 'task_id', value: taskId })).map((link) => link.tag_id as string);

/**
 * Every task beneath a task (or, given null, every task in the outline), to any depth, among the tasks of its project.
 * One `enter` turns down is left out, with everything beneath it.
 */
export function beneathOf(taskId: string | null, tasks: readonly Row[], enter: (t: Row) => boolean = () => true): Row[] {
  const found: Row[] = [];
  const queue = [taskId];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const t of tasks) {
      if (t.parent_id === id && !found.includes(t) && enter(t)) {
        found.push(t);
        queue.push(t.id as string);
      }
    }
  }
  return found;
}

/** What completing a repeating task at `completedAt` creates, worked out from the task and those beneath it now. */
async function successorPlan(mutations: Mutations, task: Row, completedAt: string): Promise<PlannedTask[]> {
  const projectId = task.project_id as string | null;
  const tasks = await mutations.list('task', { column: 'project_id', value: projectId });
  const beneath = projectId === null ? [] : beneathOf(task.id as string, tasks);
  const occurrence = occurrenceOf(task, await tagIdsOf(mutations, task.id as string));
  const after = task.position as string | null;
  const next =
    after === null
      ? null
      : (tasks
          .filter((t) => t.parent_id === task.parent_id && t.position !== null && (t.position as string) > after)
          .map((t) => t.position as string)
          .sort()[0] ?? null);
  return planSuccessor(
    { ...occurrence, repeatMode: occurrence.repeatMode!, repeatTimeZone: occurrence.repeatTimeZone! },
    await Promise.all(beneath.map(async (t) => ({ ...occurrenceOf(t, await tagIdsOf(mutations, t.id as string)), leftBehind: t.dropped_at !== null || t.deleted_at !== null }))),
    completedAt,
    after === null ? null : positionBetween(after, next),
  );
}

/**
 * Creates the next occurrence of a repeating task that has just been completed or skipped, unless it already has one
 * (kept when an earlier completion was undone), so an occurrence never has more than one. The caller has read the task.
 */
export async function createSuccessor(mutations: Mutations, task: Row, completedAt: string): Promise<void> {
  if (task.repeat_mode === null || task.repeat_time_zone === null) return;
  await mutations.lock('task-hierarchy');
  if (await mutations.exists('task', await successorId(task.id as string))) return;
  for (const planned of await successorPlan(mutations, task, completedAt)) {
    await mutations.create('task', planned.id, {
      title: planned.title,
      note: planned.note ?? '',
      project_id: planned.projectId,
      parent_id: planned.parentId,
      position: planned.position,
      created_at: planned.createdAt,
      defer_until: planned.deferUntil,
      due_at: planned.dueAt,
      repeat_mode: planned.repeatMode,
      repeat_time_zone: planned.repeatTimeZone,
      repeat_day: planned.repeatDay,
    });
    for (const link of planned.tags) await mutations.create('task_tag', link.id, { task_id: planned.id, tag_id: link.tagId });
  }
}

/**
 * When a repeating task is reopened, the next occurrence that completing or skipping it created and the copies beneath
 * it, deepest first, as long as nothing has been done to them since, so they can be taken away; otherwise none, and
 * both are kept. The caller has read the task, still completed or dropped.
 */
export async function untouchedSuccessor(mutations: Mutations, task: Row): Promise<Row[]> {
  const finishedAt = (task.completed_at ?? task.dropped_at) as string | null;
  if (task.repeat_mode === null || task.repeat_time_zone === null || finishedAt === null) return [];
  await mutations.lock('task-hierarchy');
  const successor = await mutations.read('task', await successorId(task.id as string));
  // A deleted next occurrence is gone already, so there is nothing to take away or to ask about.
  if (!successor || successor.deleted_at !== null) return [];
  const tree = [successor, ...beneathOf(successor.id as string, await mutations.list('task', { column: 'project_id', value: successor.project_id as string | null }))];
  const current: CurrentTask[] = await Promise.all(
    tree.map(async (t) => ({
      ...occurrenceOf(t, await tagIdsOf(mutations, t.id as string)),
      completedAt: t.completed_at as string | null,
      droppedAt: t.dropped_at as string | null,
      deletedAt: t.deleted_at as string | null,
      flagged: t.flagged as boolean,
    })),
  );
  if (!successorUntouched(await successorPlan(mutations, task, finishedAt), current)) return [];
  // The deepest first, as a task's children refer to it.
  return tree.reverse();
}

/** Deletes tasks, children before their parents, with their links to tags. */
export async function removeTasks(mutations: Mutations, tasks: readonly Row[]): Promise<void> {
  for (const t of tasks) {
    for (const link of await mutations.list('task_tag', { column: 'task_id', value: t.id as string })) await mutations.delete('task_tag', link.id as string);
    await mutations.delete('task', t.id as string);
  }
}
