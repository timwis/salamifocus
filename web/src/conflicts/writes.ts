import { operationMetadata, OperationName, positionBetween, type Conflict } from '@salamifocus/domain';
import type { Transaction } from '@powersync/web';
import { db } from '../powersync.ts';
import { moveTaskIn } from '../writes.ts';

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

/** The operation that sets each column of an item, apart from where a task is, with the columns it sets together. */
const setters: Record<string, { op: OperationName; columns: string[] }[]> = {
  task: [
    { op: OperationName.renameTask, columns: ['title'] },
    { op: OperationName.editTaskNote, columns: ['note'] },
    { op: OperationName.deferTask, columns: ['defer_until'] },
    { op: OperationName.setTaskDue, columns: ['due_at'] },
    { op: OperationName.setTaskRepeat, columns: ['repeat_mode', 'repeat_time_zone'] },
  ],
  project: [
    { op: OperationName.renameProject, columns: ['name'] },
    { op: OperationName.moveProject, columns: ['folder_id'] },
    { op: OperationName.deferProject, columns: ['defer_until'] },
    { op: OperationName.setProjectDue, columns: ['due_at'] },
  ],
  folder: [
    { op: OperationName.renameFolder, columns: ['name'] },
    { op: OperationName.moveFolder, columns: ['parent_id'] },
  ],
  tag: [
    { op: OperationName.renameTag, columns: ['name'] },
    { op: OperationName.moveTag, columns: ['parent_id'] },
  ],
  setting: [
    { op: OperationName.designateFolder, columns: ['personal_folder_id'] },
    { op: OperationName.designateFolder, columns: ['work_folder_id'] },
    { op: OperationName.designatePeopleTag, columns: ['people_tag_id'] },
  ],
};

/** Puts back the values that were replaced, each as the edit it would be if the user made it now. */
export function restoreReplaced(conflict: Conflict) {
  const { entity, entityId: id } = conflict;
  const replaced = (conflict.details.changes[0]?.before ?? {}) as Record<string, string | null>;
  return db.writeTransaction(async (tx) => {
    for (const { op, columns } of setters[entity] ?? []) {
      const given = columns.filter((column) => column in replaced);
      if (given.length === 0) continue;
      const assignments = given.map((column) => `${column} = ?`).join(', ');
      await tx.execute(`UPDATE ${tables[entity]} SET ${assignments}, _metadata = ? WHERE id = ?`, [...given.map((column) => replaced[column]), operationMetadata(op), id]);
    }
    if (entity === 'task') await putBack(tx, id, replaced);
    await resolveIn(tx, conflict);
  });
}

/** Returns a task to the project, and the task above it, that it was moved away from. */
async function putBack(tx: Transaction, taskId: string, replaced: Record<string, string | null>) {
  if (replaced.project_id !== undefined) await moveTaskIn(tx, taskId, replaced.project_id, operationMetadata(OperationName.moveTask));
  const parentId = replaced.parent_id;
  // Moving to another project has already taken it out from beneath anything.
  if (parentId === undefined || (parentId === null && replaced.project_id !== undefined)) return;
  const { last } = await tx.get<{ last: string | null }>(
    'SELECT max(position) AS last FROM tasks WHERE parent_id IS ? AND project_id IS (SELECT project_id FROM tasks WHERE id = ?) AND id != ?',
    [parentId, taskId, taskId],
  );
  await tx.execute('UPDATE tasks SET parent_id = ?, position = ?, _metadata = ? WHERE id = ?', [parentId, positionBetween(last, null), operationMetadata(OperationName.nestTask), taskId]);
}
