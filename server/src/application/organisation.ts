import { isProjectKind, nameProblem, normaliseName, OperationName, positionProblem, ProjectKind, ProjectStatus, scopeFolderColumn, settingsId, wouldNestInItself } from '@salamifocus/domain';
import * as args from './arguments.ts';
import { keepUnseen, nearestSurviving, putBackIn, raiseFinished, raiseOutside } from './containers.ts';
import type { Mutations } from './mutations.ts';
import type { OperationDefinition } from './operations.ts';
import { beneathOf } from './recurrence.ts';
import { Rejection } from './rejection.ts';
import { editDeleted } from './undeletion.ts';

export function checkName(name: string): string {
  const problem = nameProblem(name);
  if (problem) throw new Rejection('invalid_name', problem);
  return normaliseName(name);
}

export function checkPosition(position: string): string {
  const problem = positionProblem(position);
  if (problem) throw new Rejection('invalid_position', problem);
  return position;
}

/** Checks that a folder can take something: it exists and has not been deleted. Holds it until the operation ends. */
export async function checkFolderExists(mutations: Mutations, folderId: string | null | undefined): Promise<void> {
  if (!folderId) return;
  const folder = await mutations.read('folder', folderId);
  if (!folder || folder.deleted_at !== null) throw new Rejection('not_found', 'That folder no longer exists.');
}

/** Checks that work can be put in a project: it exists and has not been completed or dropped. */
export async function checkOpenProject(mutations: Mutations, projectId: string): Promise<void> {
  const project = await mutations.read('project', projectId);
  if (!project || project.deleted_at !== null) throw new Rejection('not_found', 'That project no longer exists.');
  // Another device may have finished or dropped it while this one was offline.
  if (project.completed_at !== null) throw new Rejection('project_completed', 'That project has already been completed.');
  if (project.dropped_at !== null) throw new Rejection('project_dropped', 'That project has been dropped.');
}

/**
 * The folder a new item goes in. One a device put in a folder deleted elsewhere goes in the nearest that is left, so
 * that it, and what the device went on to put in it, is not lost.
 */
async function folderFor(mutations: Mutations, folderId: string | null) {
  if (mutations.performed.shown) return nearestSurviving(mutations, 'folder', folderId);
  await checkFolderExists(mutations, folderId);
  return { id: folderId, closed: null };
}

async function checkNew(mutations: Mutations, entity: 'folder' | 'project', id: string): Promise<void> {
  if (await mutations.exists(entity, id)) throw new Rejection('already_exists', 'Something with that id already exists.');
}

export interface CreateFolderArgs {
  folderId: string;
  name: string;
  parentId: string | null;
  position: string;
}

export const createFolder: OperationDefinition<CreateFolderArgs> = {
  name: OperationName.createFolder,
  parse(input) {
    const a = args.record(input);
    return {
      folderId: args.uuid(a, 'folderId'),
      name: args.text(a, 'name'),
      parentId: args.nullableUuid(a, 'parentId') ?? null,
      position: args.text(a, 'position'),
    };
  },
  async apply(mutations, { folderId, name, parentId, position }) {
    const values = { name: checkName(name), position: checkPosition(position) };
    await checkNew(mutations, 'folder', folderId);
    const parent = await folderFor(mutations, parentId);
    await mutations.create('folder', folderId, { ...values, parent_id: parent.id });
    await raiseOutside(mutations, { entity: 'folder', id: folderId }, 'parent_id', parentId, parent);
  },
};

export interface RenameArgs {
  id: string;
  name: string;
}

export const renameFolder: OperationDefinition<RenameArgs> = {
  name: OperationName.renameFolder,
  parse(input) {
    const a = args.record(input);
    return { id: args.uuid(a, 'folderId'), name: args.text(a, 'name') };
  },
  async apply(mutations, { id, name }) {
    await mutations.edit('folder', id, { name: checkName(name) });
  },
};

export interface MoveFolderArgs {
  folderId: string;
  /** The folder to move into, null for the top level, or undefined to stay in the same folder. */
  parentId: string | null | undefined;
  position: string | undefined;
}

export const moveFolder: OperationDefinition<MoveFolderArgs> = {
  name: OperationName.moveFolder,
  parse(input) {
    const a = args.record(input);
    return {
      folderId: args.uuid(a, 'folderId'),
      parentId: args.nullableUuid(a, 'parentId'),
      position: args.optionalText(a, 'position'),
    };
  },
  async apply(mutations, { folderId, parentId, position }) {
    if (parentId === undefined && position === undefined) {
      throw new Rejection('invalid_arguments', 'A move needs a new folder or a new position.');
    }
    const patch: Record<string, string | null> = {};
    if (position !== undefined) patch.position = checkPosition(position);
    if (parentId !== undefined) {
      // Two devices moving folders into each other at once could otherwise
      // both pass the check below and form a cycle together.
      await mutations.lock('folder-hierarchy');
      await checkFolderExists(mutations, parentId);
      const parents = new Map((await mutations.list('folder')).map((f) => [f.id as string, f.parent_id as string | null]));
      if (wouldNestInItself(folderId, parentId, (id) => parents.get(id))) {
        throw new Rejection('would_nest_in_itself', 'A folder cannot go inside itself.');
      }
      patch.parent_id = parentId;
    }
    await mutations.edit('folder', folderId, patch);
  },
};

export interface DeleteFolderArgs {
  folderId: string;
  deletedAt: string;
}

/**
 * Deletes an empty folder; one with anything in it, finished or not, is refused, so nothing is lost with it. A folder
 * designated for an Actionable perspective stops being.
 */
export const deleteFolder: OperationDefinition<DeleteFolderArgs> = {
  name: OperationName.deleteFolder,
  parse(input, now) {
    const a = args.record(input);
    return { folderId: args.uuid(a, 'folderId'), deletedAt: args.timestamp(a, 'deletedAt', now) };
  },
  async apply(mutations, { folderId, deletedAt }) {
    const folder = await mutations.read('folder', folderId);
    if (!folder) throw new Rejection('not_found', 'That folder no longer exists.');
    if (folder.deleted_at !== null) return;
    const contents = [
      ...(await mutations.list('folder', { column: 'parent_id', value: folderId })),
      ...(await mutations.list('project', { column: 'folder_id', value: folderId })),
    ];
    if (contents.some((item) => item.deleted_at === null)) throw new Rejection('folder_not_empty', 'A folder with anything in it cannot be deleted.');
    const settings = await mutations.read('setting', settingsId);
    for (const column of Object.values(scopeFolderColumn)) {
      if (settings?.[column] === folderId) await mutations.update('setting', settingsId, { [column]: null });
    }
    await mutations.markDeleted('folder', folder, deletedAt);
  },
};

export interface CreateProjectArgs {
  projectId: string;
  name: string;
  kind: ProjectKind;
  folderId: string | null;
  position: string;
}

export const createProject: OperationDefinition<CreateProjectArgs> = {
  name: OperationName.createProject,
  parse(input) {
    const a = args.record(input);
    if (!isProjectKind(a.kind)) throw new Rejection('invalid_arguments', 'kind must be "project" or "single_actions".');
    return {
      projectId: args.uuid(a, 'projectId'),
      name: args.text(a, 'name'),
      kind: a.kind,
      folderId: args.nullableUuid(a, 'folderId') ?? null,
      position: args.text(a, 'position'),
    };
  },
  async apply(mutations, { projectId, name, kind, folderId, position }) {
    const values = { name: checkName(name), kind, position: checkPosition(position) };
    await checkNew(mutations, 'project', projectId);
    const folder = await folderFor(mutations, folderId);
    await mutations.create('project', projectId, { ...values, folder_id: folder.id });
    await raiseOutside(mutations, { entity: 'project', id: projectId }, 'folder_id', folderId, folder);
  },
};

export const renameProject: OperationDefinition<RenameArgs> = {
  name: OperationName.renameProject,
  parse(input) {
    const a = args.record(input);
    return { id: args.uuid(a, 'projectId'), name: args.text(a, 'name') };
  },
  async apply(mutations, { id, name }) {
    await mutations.edit('project', id, { name: checkName(name) });
  },
};

export interface MoveProjectArgs {
  projectId: string;
  /** The folder to move into, null for the top level, or undefined to stay in the same folder. */
  folderId: string | null | undefined;
  position: string | undefined;
}

export const moveProject: OperationDefinition<MoveProjectArgs> = {
  name: OperationName.moveProject,
  parse(input) {
    const a = args.record(input);
    return {
      projectId: args.uuid(a, 'projectId'),
      folderId: args.nullableUuid(a, 'folderId'),
      position: args.optionalText(a, 'position'),
    };
  },
  async apply(mutations, { projectId, folderId, position }) {
    if (folderId === undefined && position === undefined) {
      throw new Rejection('invalid_arguments', 'A move needs a new folder or a new position.');
    }
    const patch: Record<string, string | null> = {};
    if (position !== undefined) patch.position = checkPosition(position);
    if (folderId !== undefined) {
      await checkFolderExists(mutations, folderId);
      patch.folder_id = folderId;
    }
    await mutations.edit('project', projectId, patch);
  },
};

export interface DeferProjectArgs {
  projectId: string;
  /** When the project's tasks come back to attention, or null to stop deferring it. */
  deferUntil: string | null;
}

/** Defers a project or single-action list, and with it every task inside. */
export const deferProject: OperationDefinition<DeferProjectArgs> = {
  name: OperationName.deferProject,
  parse(input) {
    const a = args.record(input);
    return { projectId: args.uuid(a, 'projectId'), deferUntil: args.nullableTime(a, 'deferUntil') };
  },
  async apply(mutations, { projectId, deferUntil }) {
    await mutations.edit('project', projectId, { defer_until: deferUntil });
  },
};

export interface SetProjectDueArgs {
  projectId: string;
  dueAt: string | null;
}

/** Sets or clears a project's due date, which every task inside is due by. */
export const setProjectDue: OperationDefinition<SetProjectDueArgs> = {
  name: OperationName.setProjectDue,
  parse(input) {
    const a = args.record(input);
    return { projectId: args.uuid(a, 'projectId'), dueAt: args.nullableTime(a, 'dueAt') };
  },
  async apply(mutations, { projectId, dueAt }) {
    await mutations.edit('project', projectId, { due_at: dueAt });
  },
};

export interface ProjectArgs {
  projectId: string;
}

/** Pauses a project or single-action list: it can still be inspected and edited, but none of its tasks are available. */
export const pauseProject: OperationDefinition<ProjectArgs> = {
  name: OperationName.pauseProject,
  parse(input) {
    return { projectId: args.uuid(args.record(input), 'projectId') };
  },
  async apply(mutations, { projectId }) {
    await mutations.edit('project', projectId, { status: ProjectStatus.paused });
  },
};

/** Makes a paused project active again, so its tasks can be available once more. */
export const resumeProject: OperationDefinition<ProjectArgs> = {
  name: OperationName.resumeProject,
  parse(input) {
    return { projectId: args.uuid(args.record(input), 'projectId') };
  },
  async apply(mutations, { projectId }) {
    await mutations.edit('project', projectId, { status: ProjectStatus.active });
  },
};

export interface CompleteProjectArgs {
  projectId: string;
  completedAt: string;
  /** The unfinished tasks in it that the user agreed to complete with it, or undefined for whatever is there (see `keepUnseen`). */
  beneath: string[] | undefined;
}

/**
 * Completes a project, and with it the unfinished tasks in it; their repeats end. What was dropped stays dropped. A
 * single-action list is never completed. A client asks the user before completing any tasks.
 */
export const completeProject: OperationDefinition<CompleteProjectArgs> = {
  name: OperationName.completeProject,
  parse(input, now) {
    const a = args.record(input);
    return { projectId: args.uuid(a, 'projectId'), completedAt: args.timestamp(a, 'completedAt', now), beneath: args.optionalUuids(a, 'beneath') };
  },
  async apply(mutations, { projectId, completedAt, beneath }) {
    await mutations.lock('task-hierarchy');
    const project = await mutations.read('project', projectId);
    if (!project) throw new Rejection('not_found', 'That project no longer exists.');
    if (project.kind === ProjectKind.singleActions) throw new Rejection('never_completed', 'A single-action list is never completed.');
    const closing = { entity: 'project', row: project, end: 'completed_at', at: completedAt } as const;
    if (project.completed_at !== null || project.dropped_at !== null) return raiseFinished(mutations, closing);
    if (project.deleted_at !== null) return editDeleted(mutations, 'project', project, { completed_at: completedAt });
    await keepUnseen(mutations, closing, beneath);
    const tasks = await mutations.list('task', { column: 'project_id', value: projectId });
    for (const t of beneathOf(null, tasks, (t) => t.dropped_at === null && t.deleted_at === null)) {
      if (t.completed_at === null) await mutations.update('task', t.id as string, { completed_at: completedAt });
    }
    await mutations.update('project', projectId, { completed_at: completedAt });
  },
};

export interface DropProjectArgs {
  projectId: string;
  droppedAt: string;
  /** The unfinished tasks in it on the device, or undefined to drop whatever is there (see `keepUnseen`). */
  beneath: string[] | undefined;
}

/** Drops a project or single-action list: decided against. Its tasks count as dropped while it is. */
export const dropProject: OperationDefinition<DropProjectArgs> = {
  name: OperationName.dropProject,
  parse(input, now) {
    const a = args.record(input);
    return { projectId: args.uuid(a, 'projectId'), droppedAt: args.timestamp(a, 'droppedAt', now), beneath: args.optionalUuids(a, 'beneath') };
  },
  async apply(mutations, { projectId, droppedAt, beneath }) {
    await mutations.lock('task-hierarchy');
    const project = await mutations.read('project', projectId);
    if (!project) throw new Rejection('not_found', 'That project no longer exists.');
    const closing = { entity: 'project', row: project, end: 'dropped_at', at: droppedAt } as const;
    if (project.completed_at !== null || project.dropped_at !== null) return raiseFinished(mutations, closing);
    if (project.deleted_at !== null) return editDeleted(mutations, 'project', project, { dropped_at: droppedAt });
    await keepUnseen(mutations, closing, beneath);
    await mutations.update('project', projectId, { dropped_at: droppedAt });
  },
};

/**
 * Brings back a completed or dropped project. Tasks completed with it stay completed; dropped ones were never changed.
 * Any added elsewhere and moved out when it was finished go back.
 */
export const reopenProject: OperationDefinition<ProjectArgs> = {
  name: OperationName.reopenProject,
  parse(input) {
    return { projectId: args.uuid(args.record(input), 'projectId') };
  },
  async apply(mutations, { projectId }) {
    await mutations.lock('task-hierarchy');
    const project = await mutations.read('project', projectId);
    if (project && project.deleted_at !== null) return editDeleted(mutations, 'project', project, { completed_at: null, dropped_at: null });
    await mutations.update('project', projectId, { completed_at: null, dropped_at: null });
    await putBackIn(mutations, new Set([projectId]));
  },
};

export interface DeleteProjectArgs {
  projectId: string;
  deletedAt: string;
  /** The tasks in it that the user agreed to delete with it, or undefined for whatever is there (see `keepUnseen`). */
  beneath: string[] | undefined;
}

/**
 * Deletes a project or single-action list and the tasks in it: no view shows them again, but they are kept, with this
 * operation in history. A client asks the user first when it has any tasks.
 */
export const deleteProject: OperationDefinition<DeleteProjectArgs> = {
  name: OperationName.deleteProject,
  parse(input, now) {
    const a = args.record(input);
    return { projectId: args.uuid(a, 'projectId'), deletedAt: args.timestamp(a, 'deletedAt', now), beneath: args.optionalUuids(a, 'beneath') };
  },
  async apply(mutations, { projectId, deletedAt, beneath }) {
    await mutations.lock('task-hierarchy');
    const project = await mutations.read('project', projectId);
    if (!project) throw new Rejection('not_found', 'That project no longer exists.');
    if (project.deleted_at !== null) return;
    await keepUnseen(mutations, { entity: 'project', row: project, end: 'deleted_at', at: deletedAt }, beneath);
    for (const t of await mutations.list('task', { column: 'project_id', value: projectId })) {
      if (t.deleted_at === null) await mutations.markDeleted('task', t, deletedAt);
    }
    await mutations.markDeleted('project', project, deletedAt);
  },
};

export const organisationOperations = [
  createFolder,
  renameFolder,
  moveFolder,
  deleteFolder,
  createProject,
  renameProject,
  moveProject,
  deferProject,
  setProjectDue,
  pauseProject,
  resumeProject,
  completeProject,
  dropProject,
  reopenProject,
  deleteProject,
];
