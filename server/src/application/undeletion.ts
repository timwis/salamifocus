import { ConflictKind, OperationName, settingsId, type ConflictDetails } from '@salamifocus/domain';
import * as args from './arguments.ts';
import { moveChildren, nearestOpenPlace, nearestSurviving, positionIn, raiseLanded, raiseOutside } from './containers.ts';
import type { Entity, Mutations, Row } from './mutations.ts';
import type { OperationDefinition } from './operations.ts';
import { createSuccessor } from './recurrence.ts';
import { Rejection } from './rejection.ts';

/**
 * Something done on a device to an item deleted on another. It stays deleted, and the change is kept on it to be found
 * if the deletion is undone. Anything but a device finds it gone, so there is nothing to change.
 */
export async function editDeleted(mutations: Mutations, entity: Entity, row: Row, patch: Row): Promise<void> {
  if (mutations.performed.shown) await mutations.edit(entity, row.id as string, patch);
}

const deletable = ['task', 'project', 'folder', 'tag'] as const;
type Deletable = (typeof deletable)[number];

export interface UndoDeletionArgs {
  /** Anything the deletion took, whether or not it was what the user deleted. */
  entity: Deletable;
  id: string;
}

/**
 * Brings back everything that one deletion took: the item, what was deleted with it, the tags it took off tasks and
 * the settings it cleared, with any changes made since. Each goes back where it was, or if that has gone to the
 * nearest place left. What had been moved out to save it from the deletion goes back in, unless it has moved again.
 */
export const undoDeletion: OperationDefinition<UndoDeletionArgs> = {
  name: OperationName.undoDeletion,
  parse(input) {
    const a = args.record(input);
    const entity = deletable.find((name) => name === a.entity);
    if (!entity) throw new Rejection('invalid_arguments', `entity must be one of ${deletable.join(', ')}.`);
    return { entity, id: args.uuid(a, 'id') };
  },
  async apply(mutations, { entity, id }) {
    await mutations.lock('task-hierarchy');
    await mutations.lock('tag-hierarchy');
    const item = await mutations.read(entity, id);
    if (!item) throw new Rejection('not_found', `That ${entity} no longer exists.`);
    // Another device has undone it already.
    if (item.deleted_at === null) return;

    const deletion = await mutations.deletionOf(entity, id);
    const restored: { entity: Deletable; id: string }[] = [];
    for (const change of deletion) {
      const kind = deletable.find((name) => name === change.entity);
      const deletedAt = change.after?.deleted_at;
      if (!kind || !deletedAt) continue;
      // Left alone if it has been brought back, and perhaps deleted again, since.
      if ((await mutations.read(kind, change.entityId))?.deleted_at !== deletedAt) continue;
      await mutations.update(kind, change.entityId, { deleted_at: null });
      restored.push({ entity: kind, id: change.entityId });
    }

    for (const change of deletion) {
      if (change.entity === 'task_tag' && change.kind === 'delete') await putTagBack(mutations, change.entityId, change.before as Row);
      if (change.entity === 'setting') await putSettingsBack(mutations, change.before as Row);
    }
    for (const item of restored) await findPlace(mutations, item);
    await settleConflicts(mutations, new Set(restored.map((item) => item.id)));
    for (const item of restored) if (item.entity === 'task') await carryOn(mutations, item.id);
  },
};

async function putTagBack(mutations: Mutations, linkId: string, link: Row): Promise<void> {
  const [taskId, tagId] = [link.task_id as string, link.tag_id as string];
  const [task, tag] = [await mutations.read('task', taskId), await mutations.read('tag', tagId)];
  if (!task || !tag || tag.deleted_at !== null || (await mutations.taskTagId(taskId, tagId)) !== null || (await mutations.exists('task_tag', linkId))) return;
  await mutations.create('task_tag', linkId, { task_id: taskId, tag_id: tagId });
}

/** Designates again what the deletion stopped being so, unless something else has been designated since. */
async function putSettingsBack(mutations: Mutations, before: Row): Promise<void> {
  const settings = await mutations.read('setting', settingsId);
  const cleared = Object.entries(before).filter(([column]) => settings?.[column] === null);
  if (cleared.length > 0) await mutations.update('setting', settingsId, Object.fromEntries(cleared));
}

/** Moves something brought back out of anything that has since been deleted, or finished with it still to do. */
async function findPlace(mutations: Mutations, { entity, id }: { entity: Deletable; id: string }): Promise<void> {
  const row = (await mutations.read(entity, id))!;
  if (entity !== 'task') {
    const column = entity === 'project' ? 'folder_id' : 'parent_id';
    const above = await nearestSurviving(mutations, entity === 'tag' ? 'tag' : 'folder', row[column] as string | null);
    if (!above.closed) return;
    await mutations.update(entity, id, { [column]: above.id });
    return raiseOutside(mutations, { entity, id }, column, row[column] as string | null, above);
  }
  const place = { projectId: row.project_id as string | null, parentId: row.parent_id as string | null };
  const landing = await nearestOpenPlace(mutations, place);
  const finished = row.completed_at !== null || row.dropped_at !== null;
  // What was finished already can stay in something finished.
  if (!landing.closed || (finished && landing.closed.end !== 'deleted_at')) return;
  const position = await positionIn(mutations, landing, landing.after);
  await mutations.update('task', id, { project_id: landing.projectId, parent_id: landing.parentId, position });
  await moveChildren(mutations, id, place.projectId, landing.projectId);
  await raiseLanded(mutations, id, { ...place, position: row.position as string | null }, { ...landing, position });
}

/** Deals with the conflicts that undoing the deletion answers. */
async function settleConflicts(mutations: Mutations, restored: ReadonlySet<string>): Promise<void> {
  for (const conflict of await mutations.list('conflict', { column: 'resolved_at', value: null })) {
    const { container, changes } = conflict.details as unknown as ConflictDetails;
    if (conflict.kind === ConflictKind.deleted && restored.has(conflict.entity_id as string)) {
      // Put on a task while the tag was deleted, or not known of when it was.
      for (const change of changes) if (change.entity === 'task_tag' && change.after) await putTagBack(mutations, change.entityId, change.after as Row);
    } else if (conflict.kind === ConflictKind.relocated && container && restored.has(container.id)) {
      const change = changes[0]!;
      await putBackIn(mutations, change.entity as Entity, change.entityId, change.before as Row, change.after as Row);
    } else continue;
    await mutations.update('conflict', conflict.id as string, { resolved_at: mutations.now });
  }
}

/** Returns something to where it was before it was moved out, if it is still in what it was moved to. */
async function putBackIn(mutations: Mutations, entity: Entity, id: string, before: Row, after: Row): Promise<void> {
  const row = await mutations.read(entity, id);
  if (!row || row.deleted_at !== null || Object.keys(after).some((column) => column !== 'position' && row[column] !== after[column])) return;
  if (entity !== 'task') return mutations.update(entity, id, before);
  const was = { ...row, ...before };
  const place = { projectId: was.project_id as string | null, parentId: was.parent_id as string | null };
  if ((await nearestOpenPlace(mutations, place)).closed) return;
  await mutations.update('task', id, before);
  await moveChildren(mutations, id, row.project_id as string | null, place.projectId);
}

/** Creates the next occurrence of a repeating task that was completed or skipped on another device while it was deleted. */
async function carryOn(mutations: Mutations, taskId: string): Promise<void> {
  const task = (await mutations.read('task', taskId))!;
  const finishedAt = task.completed_at ?? task.dropped_at;
  if (!task.repeat_mode || finishedAt === null) return;
  if (await mutations.finishedSinceDeletion(taskId)) await createSuccessor(mutations, task, finishedAt as string);
}
