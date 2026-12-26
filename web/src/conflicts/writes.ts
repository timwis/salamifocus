import { operationMetadata, OperationName, positionBetween, type Conflict, type RepeatMode } from '@salamifocus/domain';
import type { Transaction } from '@powersync/web';
import { db } from '../powersync.ts';
import { deviceTimeZone, moveTaskIn, setTaskRepeatIn } from '../writes.ts';

// Dealing with a conflict is written together with marking it as dealt with, so neither happens without the other.

/** Leaves everything as it is. */
export function dismissConflict(conflict: Conflict) {
  return db.writeTransaction((tx) => resolveIn(tx, conflict));
}

function resolveIn(tx: Transaction, conflict: Conflict) {
  return tx.execute('UPDATE conflicts SET resolved_at = ?, _metadata = ? WHERE id = ?', [new Date().toISOString(), operationMetadata(OperationName.resolveConflict), conflict.id]);
}

/**
 * Brings back an item deleted on another device, with what went with it, which is what has the same time of deletion.
 * The server works out the rest, once it hears of it: tags the deletion took off tasks, what had been moved out of the
 * item, where things go if their place has gone since, and any other conflicts this answers.
 */
export function undoDeletion(conflict: Conflict, { entity, id }: { entity: string; id: string }) {
  const metadata = operationMetadata(OperationName.undoDeletion);
  return db.writeTransaction(async (tx) => {
    const item = await tx.getOptional<{ deleted_at: string | null }>(`SELECT deleted_at FROM ${tables[entity]} WHERE id = ?`, [id]);
    if (item?.deleted_at) {
      // The item itself comes first: the server reads the operation from it.
      await tx.execute(`UPDATE ${tables[entity]} SET deleted_at = NULL, _metadata = ? WHERE id = ?`, [metadata, id]);
      for (const table of ['projects', 'tasks', 'tags']) {
        await tx.execute(`UPDATE ${table} SET deleted_at = NULL, _metadata = ? WHERE deleted_at = ?`, [metadata, item.deleted_at]);
      }
    }
    await resolveIn(tx, conflict);
  });
}

const tables: Record<string, string> = { task: 'tasks', project: 'projects', folder: 'folders', tag: 'tags', setting: 'settings' };

/** The operation that sets each column of an item, apart from where a task is and how it repeats. */
const setters: Record<string, { op: OperationName; column: string }[]> = {
  task: [
    { op: OperationName.renameTask, column: 'title' },
    { op: OperationName.editTaskNote, column: 'note' },
    { op: OperationName.deferTask, column: 'defer_until' },
    { op: OperationName.setTaskDue, column: 'due_at' },
  ],
  project: [
    { op: OperationName.renameProject, column: 'name' },
    { op: OperationName.moveProject, column: 'folder_id' },
    { op: OperationName.deferProject, column: 'defer_until' },
    { op: OperationName.setProjectDue, column: 'due_at' },
  ],
  folder: [
    { op: OperationName.renameFolder, column: 'name' },
    { op: OperationName.moveFolder, column: 'parent_id' },
  ],
  tag: [
    { op: OperationName.renameTag, column: 'name' },
    { op: OperationName.moveTag, column: 'parent_id' },
  ],
  setting: [
    { op: OperationName.designateFolder, column: 'personal_folder_id' },
    { op: OperationName.designateFolder, column: 'work_folder_id' },
    { op: OperationName.designatePeopleTag, column: 'people_tag_id' },
  ],
};

/** Puts back the values that were replaced, each as the edit it would be if the user made it now. */
export function restoreReplaced(conflict: Conflict) {
  const { entity, entityId: id } = conflict;
  const replaced = (conflict.details.changes[0]?.before ?? {}) as Record<string, string | null>;
  return db.writeTransaction(async (tx) => {
    for (const { op, column } of setters[entity] ?? []) {
      if (column in replaced) await tx.execute(`UPDATE ${tables[entity]} SET ${column} = ?, _metadata = ? WHERE id = ?`, [replaced[column], operationMetadata(op), id]);
    }
    if (entity === 'task') {
      await restoreRepeat(tx, id, replaced);
      await putBack(tx, id, replaced);
    }
    await resolveIn(tx, conflict);
  });
}

/** Sets how a task repeats again. If it has stopped, that took away the time zone its dates were counted in, so they are counted in this device's. */
async function restoreRepeat(tx: Transaction, taskId: string, replaced: Record<string, string | null>) {
  if (replaced.repeat_mode === undefined && replaced.repeat_time_zone === undefined) return;
  const task = await tx.get<{ repeat_mode: RepeatMode | null; repeat_time_zone: string | null }>('SELECT repeat_mode, repeat_time_zone FROM tasks WHERE id = ?', [taskId]);
  const mode = replaced.repeat_mode === undefined ? task.repeat_mode : (replaced.repeat_mode as RepeatMode | null);
  await setTaskRepeatIn(tx, taskId, mode, replaced.repeat_time_zone ?? task.repeat_time_zone ?? deviceTimeZone());
}

/** Returns a task to the project, and the task above it, that it was moved away from, unless it is back there already. */
async function putBack(tx: Transaction, taskId: string, replaced: Record<string, string | null>) {
  const { parent_id: parentId } = replaced;
  const placeOf = (id: string) => tx.getOptional<{ project_id: string | null; parent_id: string | null }>('SELECT project_id, parent_id FROM tasks WHERE id = ?', [id]);
  // A task can only go beneath another in the same project, which the conflict leaves out if the edit did not change it.
  const projectId = parentId ? (await placeOf(parentId))?.project_id : replaced.project_id;
  if (projectId !== undefined && projectId !== (await placeOf(taskId))?.project_id) await moveTaskIn(tx, taskId, projectId, operationMetadata(OperationName.moveTask));
  if (parentId === undefined || parentId === (await placeOf(taskId))?.parent_id) return;
  const { last } = await tx.get<{ last: string | null }>(
    'SELECT max(position) AS last FROM tasks WHERE parent_id IS ? AND project_id IS (SELECT project_id FROM tasks WHERE id = ?) AND id != ?',
    [parentId, taskId, taskId],
  );
  await tx.execute('UPDATE tasks SET parent_id = ?, position = ?, _metadata = ? WHERE id = ?', [parentId, positionBetween(last, null), operationMetadata(OperationName.nestTask), taskId]);
}
