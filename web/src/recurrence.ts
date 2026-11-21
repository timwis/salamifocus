import { planSuccessor, positionBetween, successorId, type OccurrenceTask, type PlannedTask, type RepeatMode } from '@salamifocus/domain';
import type { Transaction } from '@powersync/web';

// The client's copy of what completing a repeating task creates, worked out as the server does
// (server/src/application/recurrence.ts), so the next occurrence shows at once, even offline.

interface TaskRow {
  id: string;
  title: string;
  note: string | null;
  project_id: string | null;
  parent_id: string | null;
  position: string | null;
  defer_until: string | null;
  due_at: string | null;
  repeat_mode: RepeatMode | null;
  repeat_time_zone: string | null;
  repeat_day: number | null;
}

const columns = 'id, title, note, project_id, parent_id, position, defer_until, due_at, repeat_mode, repeat_time_zone, repeat_day';

async function occurrenceOf(tx: Transaction, row: TaskRow): Promise<OccurrenceTask> {
  const tags = await tx.getAll<{ tag_id: string }>('SELECT tag_id FROM task_tags WHERE task_id = ?', [row.id]);
  return {
    id: row.id,
    title: row.title,
    note: row.note,
    projectId: row.project_id,
    parentId: row.parent_id,
    position: row.position,
    deferUntil: row.defer_until,
    dueAt: row.due_at,
    repeatMode: row.repeat_mode,
    repeatTimeZone: row.repeat_time_zone,
    repeatDay: row.repeat_day,
    tagIds: tags.map((t) => t.tag_id),
  };
}

/** Every task beneath a task, to any depth. */
const beneath = (tx: Transaction, taskId: string) =>
  tx.getAll<TaskRow>(
    `WITH RECURSIVE beneath(id) AS (SELECT id FROM tasks WHERE parent_id = ? UNION SELECT t.id FROM tasks t JOIN beneath b ON t.parent_id = b.id)
     SELECT ${columns} FROM tasks WHERE id IN (SELECT id FROM beneath) AND id != ?`,
    [taskId, taskId],
  );

/** What completing a repeating task at `completedAt` creates, or null when it does not repeat. */
async function successorPlan(tx: Transaction, taskId: string, completedAt: string): Promise<PlannedTask[] | null> {
  const task = await tx.getOptional<TaskRow>(`SELECT ${columns} FROM tasks WHERE id = ?`, [taskId]);
  if (!task?.repeat_mode || !task.repeat_time_zone) return null;
  const occurrence = await occurrenceOf(tx, task);
  let position: string | null = null;
  if (task.position !== null) {
    const { next } = await tx.get<{ next: string | null }>(
      'SELECT min(position) AS next FROM tasks WHERE project_id IS ? AND parent_id IS ? AND position > ?',
      [task.project_id, task.parent_id, task.position],
    );
    position = positionBetween(task.position, next);
  }
  const children = task.project_id === null ? [] : await Promise.all((await beneath(tx, taskId)).map((row) => occurrenceOf(tx, row)));
  return planSuccessor({ ...occurrence, repeatMode: task.repeat_mode, repeatTimeZone: task.repeat_time_zone }, children, completedAt, position);
}

/** Creates the next occurrence of a repeating task just completed, unless it already has one. */
export async function createSuccessor(tx: Transaction, taskId: string, completedAt: string, metadata: string): Promise<void> {
  if (await tx.getOptional('SELECT 1 FROM tasks WHERE id = ?', [await successorId(taskId)])) return;
  for (const planned of (await successorPlan(tx, taskId, completedAt)) ?? []) {
    await tx.execute(
      `INSERT INTO tasks (id, title, note, project_id, parent_id, position, created_at, defer_until, due_at, repeat_mode, repeat_time_zone, repeat_day, _metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        planned.id,
        planned.title,
        planned.note ?? '',
        planned.projectId,
        planned.parentId,
        planned.position,
        planned.createdAt,
        planned.deferUntil,
        planned.dueAt,
        planned.repeatMode,
        planned.repeatTimeZone,
        planned.repeatDay,
        metadata,
      ],
    );
    for (const link of planned.tags) {
      await tx.execute('INSERT INTO task_tags (id, task_id, tag_id, _metadata) VALUES (?, ?, ?, ?)', [link.id, planned.id, link.tagId, metadata]);
    }
  }
}
