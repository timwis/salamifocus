import { deferredUntilColumn, droppedAtColumn, dueByColumn, projectStatusColumn, unavailability, type RepeatMode, type Unavailable } from '@salamifocus/domain';

/**
 * Selects how many of a task's children (the task aliased `t`) are still to do, as `unfinishedChildren`,
 * which `unavailability` needs. The server's queries count them the same way, in server/src/application/index.ts.
 */
const unfinishedChildrenColumn =
  '(SELECT count(*) FROM tasks c WHERE c.parent_id = t.id AND c.completed_at IS NULL AND c.dropped_at IS NULL AND c.deleted_at IS NULL) AS "unfinishedChildren"';

/** What a task row (aliased `t`) needs to show its availability and dates. */
export interface TaskState {
  /** When the task was completed, or null while it is unfinished. */
  completedAt: string | null;
  /** When it was dropped, itself or with something it is in, or null. */
  droppedAt: string | null;
  unfinishedChildren: number;
  /** The latest defer date among the task, the unfinished tasks it is beneath and its project. */
  deferredUntil: string | null;
  /** The task's own defer date. */
  deferUntil: string | null;
  /** The task's own due date. */
  dueAt: string | null;
  /** The earliest due date among the task, the unfinished tasks it is beneath and its project. */
  dueBy: string | null;
  /** The status of the task's project, or null when it has none. */
  projectStatus: string | null;
  /** 1 when the task itself is flagged (SQLite has no booleans). */
  flagged: number | null;
  /** How the task repeats each month, or null when it does not. */
  repeatMode: RepeatMode | null;
  /** The time zone a repeating task's next dates are counted in. */
  repeatTimeZone: string | null;
  /** The day of the month a fixed schedule falls on, once a shorter month has moved it earlier. */
  repeatDay: number | null;
}

/** Selects a task's `TaskState`. */
export const taskStateColumns = `t.completed_at AS "completedAt", ${droppedAtColumn}, ${unfinishedChildrenColumn}, ${deferredUntilColumn}, t.defer_until AS "deferUntil", ${dueByColumn}, t.due_at AS "dueAt", ${projectStatusColumn}, t.flagged, t.repeat_mode AS "repeatMode", t.repeat_time_zone AS "repeatTimeZone", t.repeat_day AS "repeatDay"`;

/** Why a task cannot be worked on at `now`, from its `TaskState`. */
export function taskUnavailability(task: Partial<TaskState>, now: Date): Unavailable[] {
  return unavailability(
    {
      completedAt: task.completedAt ?? null,
      droppedAt: task.droppedAt ?? null,
      unfinishedChildren: task.unfinishedChildren ?? 0,
      deferredUntil: task.deferredUntil ?? null,
      projectStatus: task.projectStatus ?? null,
    },
    now,
  );
}
