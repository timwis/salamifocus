import { OperationName, peopleTagColumn, settingsId, wouldNestInItself, type ChangeView } from '@salamifocus/domain';
import * as args from './arguments.ts';
import { nearestSurviving, raiseOutside, raiseRelocated } from './containers.ts';
import type { Mutations } from './mutations.ts';
import type { OperationDefinition } from './operations.ts';
import { checkName, checkPosition, type RenameArgs } from './organisation.ts';
import { Rejection } from './rejection.ts';

/** Checks that a tag can be used: it exists and has not been deleted. Holds it until the operation ends. */
export async function checkTagExists(mutations: Mutations, tagId: string | null | undefined): Promise<void> {
  if (!tagId) return;
  const tag = await mutations.read('tag', tagId);
  if (!tag || tag.deleted_at !== null) throw new Rejection('not_found', 'That tag no longer exists.');
}

export interface CreateTagArgs {
  tagId: string;
  name: string;
  parentId: string | null;
  position: string;
}

export const createTag: OperationDefinition<CreateTagArgs> = {
  name: OperationName.createTag,
  parse(input) {
    const a = args.record(input);
    return {
      tagId: args.uuid(a, 'tagId'),
      name: args.text(a, 'name'),
      parentId: args.nullableUuid(a, 'parentId') ?? null,
      position: args.text(a, 'position'),
    };
  },
  async apply(mutations, { tagId, name, parentId, position }) {
    const values = { name: checkName(name), position: checkPosition(position) };
    if (await mutations.exists('tag', tagId)) throw new Rejection('already_exists', 'Something with that id already exists.');
    if (!mutations.performed.shown) await checkTagExists(mutations, parentId);
    // As with folders, one a device put beneath a tag deleted elsewhere goes beneath the nearest that is left.
    if (parentId !== null) await mutations.lock('tag-hierarchy');
    const parent = await nearestSurviving(mutations, 'tag', parentId);
    await mutations.create('tag', tagId, { ...values, parent_id: parent.id });
    await raiseOutside(mutations, { entity: 'tag', id: tagId }, 'parent_id', parentId, parent);
  },
};

export const renameTag: OperationDefinition<RenameArgs> = {
  name: OperationName.renameTag,
  parse(input) {
    const a = args.record(input);
    return { id: args.uuid(a, 'tagId'), name: args.text(a, 'name') };
  },
  async apply(mutations, { id, name }) {
    await mutations.edit('tag', id, { name: checkName(name) });
  },
};

export interface MoveTagArgs {
  tagId: string;
  /** The tag to move under, null for the top level, or undefined to keep the same parent. */
  parentId: string | null | undefined;
  position: string | undefined;
}

export const moveTag: OperationDefinition<MoveTagArgs> = {
  name: OperationName.moveTag,
  parse(input) {
    const a = args.record(input);
    return { tagId: args.uuid(a, 'tagId'), parentId: args.nullableUuid(a, 'parentId'), position: args.optionalText(a, 'position') };
  },
  async apply(mutations, { tagId, parentId, position }) {
    if (parentId === undefined && position === undefined) {
      throw new Rejection('invalid_arguments', 'A move needs a new parent or a new position.');
    }
    const patch: Record<string, string | null> = {};
    if (position !== undefined) patch.position = checkPosition(position);
    if (parentId !== undefined) {
      // As with folders: two devices nesting tags under each other at once must not form a cycle.
      await mutations.lock('tag-hierarchy');
      await checkTagExists(mutations, parentId);
      const parents = new Map((await mutations.list('tag')).map((t) => [t.id as string, t.parent_id as string | null]));
      if (wouldNestInItself(tagId, parentId, (id) => parents.get(id))) {
        throw new Rejection('would_nest_in_itself', 'A tag cannot go inside itself.');
      }
      patch.parent_id = parentId;
    }
    await mutations.edit('tag', tagId, patch);
  },
};


export interface DeleteTagArgs {
  tagId: string;
  deletedAt: string;
  /** The tags beneath it that the user agreed to delete with it, or undefined for whatever is there. Any others were added elsewhere, and are kept. */
  beneath: string[] | undefined;
  /** Which tasks had it or a tag beneath it on the device, or undefined for whichever do. */
  links: { taskId: string; tagId: string }[] | undefined;
}

/**
 * Deletes a tag and the tags beneath it, taking each off its tasks; the tasks themselves stay, and one left with no
 * tag waits in the Inbox again. A People tag that is deleted stops being designated. A client asks the user first
 * when there are tags beneath.
 */
export const deleteTag: OperationDefinition<DeleteTagArgs> = {
  name: OperationName.deleteTag,
  parse(input, now) {
    const a = args.record(input);
    const { links } = a;
    if (links !== undefined && !Array.isArray(links)) throw new Rejection('invalid_arguments', 'links must be a list.');
    return {
      tagId: args.uuid(a, 'tagId'),
      deletedAt: args.timestamp(a, 'deletedAt', now),
      beneath: args.optionalUuids(a, 'beneath'),
      links: links?.map((link) => {
        const l = args.record(link);
        return { taskId: args.uuid(l, 'taskId'), tagId: args.uuid(l, 'tagId') };
      }),
    };
  },
  async apply(mutations, { tagId, deletedAt, beneath, links: known }) {
    await mutations.lock('tag-hierarchy');
    const tag = await mutations.read('tag', tagId);
    if (!tag) throw new Rejection('not_found', 'That tag no longer exists.');
    if (tag.deleted_at !== null) return;
    const tags = await mutations.list('tag');
    const branch = new Set([tagId]);
    // A Set grows as it is walked, so this reaches every depth.
    for (const id of branch) {
      for (const t of tags) {
        if (t.parent_id !== id || t.deleted_at !== null) continue;
        if (!beneath || beneath.includes(t.id as string)) {
          branch.add(t.id as string);
          continue;
        }
        const edit = await mutations.lastEdit('tag', t.id as string, ['parent_id']);
        const above = { parent_id: tag.parent_id as string | null };
        await mutations.update('tag', t.id as string, above);
        const closed = { entity: 'tag', id: tagId, end: 'deleted_at' } as const;
        await raiseRelocated(mutations, { entity: 'tag', id: t.id as string }, { before: { parent_id: id }, after: above, closed, edit, other: mutations.performed.edit });
      }
    }
    const settings = await mutations.read('setting', settingsId);
    if (branch.has(settings?.[peopleTagColumn] as string)) await mutations.update('setting', settingsId, { [peopleTagColumn]: null });
    for (const id of branch) {
      // Held first, so no task can be given the tag while its links are being removed.
      await mutations.read('tag', id);
      const links = await mutations.list('task_tag', { column: 'tag_id', value: id });
      for (const link of links) await mutations.delete('task_tag', link.id as string);
      await mutations.markDeleted('tag', tags.find((t) => t.id === id)!, deletedAt);
      for (const { id: taskTagId, task_id: taskId } of links as { id: string; task_id: string }[]) {
        if (!known || known.some((link) => link.taskId === taskId && link.tagId === id)) continue;
        const edit = await mutations.lastEdit('task_tag', taskTagId, ['tag_id']);
        await mutations.raiseDeleted('tag', id, { edit: edit ?? mutations.performed.edit, other: mutations.performed.edit, changes: [tagged(taskId, { taskTagId, tagId: id })] });
      }
    }
  },
};

export interface TagTaskArgs {
  taskTagId: string;
  taskId: string;
  tagId: string;
}

/** Puts a tag on a task. Adding a tag the task already has changes nothing. */
export const tagTask: OperationDefinition<TagTaskArgs> = {
  name: OperationName.tagTask,
  parse(input) {
    const a = args.record(input);
    return { taskTagId: args.uuid(a, 'taskTagId'), taskId: args.uuid(a, 'taskId'), tagId: args.uuid(a, 'tagId') };
  },
  async apply(mutations, { taskTagId, taskId, tagId }) {
    // Locking the task serialises tagging it, so the same tag cannot be added twice at once.
    const task = await mutations.read('task', taskId);
    if (!task) throw new Rejection('not_found', 'That task no longer exists.');
    const link = { taskTagId, tagId };
    const { shown, edit } = mutations.performed;
    if (shown && (await mutations.read('tag', tagId))?.deleted_at) return raiseTagDeleted(mutations, taskId, link);
    await addTaskTag(mutations, taskId, link);
    if (shown && task.deleted_at !== null) await mutations.raiseDeleted('task', taskId, { edit, changes: [tagged(taskId, link)] });
  },
};

const tagged = (taskId: string, { taskTagId, tagId }: { taskTagId: string; tagId: string }): ChangeView => ({
  entity: 'task_tag',
  entityId: taskTagId,
  kind: 'create',
  before: null,
  after: { task_id: taskId, tag_id: tagId },
});

/** Tells the user that a device put a tag on a task after it had been deleted elsewhere, keeping that in case it comes back. */
export async function raiseTagDeleted(mutations: Mutations, taskId: string, link: { taskTagId: string; tagId: string }): Promise<void> {
  await mutations.raiseDeleted('tag', link.tagId, { edit: mutations.performed.edit, changes: [tagged(taskId, link)] });
}

/** Links a tag to a task, unless the task already has it. Shared by tagging and by creating a task with tags. */
export async function addTaskTag(mutations: Mutations, taskId: string, { taskTagId, tagId }: { taskTagId: string; tagId: string }): Promise<void> {
  await checkTagExists(mutations, tagId);
  if (await mutations.exists('task_tag', taskTagId)) throw new Rejection('already_exists', 'Something with that id already exists.');
  if ((await mutations.taskTagId(taskId, tagId)) !== null) return;
  await mutations.create('task_tag', taskTagId, { task_id: taskId, tag_id: tagId });
}

export interface UntagTaskArgs {
  taskId: string;
  tagId: string;
}

/**
 * Takes a tag off a task. It removes whichever link the server holds, which
 * may not be the one the client saw: two offline devices can add the same
 * tag, and only the first link is kept. Removing a tag the task does not
 * have changes nothing.
 */
export const untagTask: OperationDefinition<UntagTaskArgs> = {
  name: OperationName.untagTask,
  parse(input) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), tagId: args.uuid(a, 'tagId') };
  },
  async apply(mutations, { taskId, tagId }) {
    const task = await mutations.read('task', taskId);
    if (!task) return;
    const link = await mutations.taskTagId(taskId, tagId);
    // While the tag is deleted, a conflict holds on to it for the tasks it was put on.
    if (link === null) return mutations.withdraw(tagId, ({ entity, after }) => entity === 'task_tag' && after?.task_id === taskId);
    await mutations.delete('task_tag', link);
    if (!mutations.performed.shown || task.deleted_at === null) return;
    const { after: before } = tagged(taskId, { taskTagId: link, tagId });
    await mutations.raiseDeleted('task', taskId, { edit: mutations.performed.edit, changes: [{ entity: 'task_tag', entityId: link, kind: 'delete', before, after: null }] });
  },
};

export const tagOperations = [createTag, renameTag, moveTag, deleteTag, tagTask, untagTask];
