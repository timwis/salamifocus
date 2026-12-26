import {
  openCondition,
  operationMetadata,
  OperationName,
  positionBetween,
  ProjectKind,
  ProjectStatus,
  scopeFolderColumn,
  peopleTagColumn,
  settingsId,
  titleFromCapture,
  type FolderScope,
  type RepeatMode,
} from '@salamifocus/domain';
import type { Transaction } from '@powersync/web';
import { db } from './powersync.ts';
import { createSuccessor, reopenedSuccessor } from './recurrence.ts';

// Every local write is a logical operation: its rows are written in one
// transaction, each tagged with the operation, and uploaded when online. A
// transaction can hold more than one operation when they belong together,
// such as creating a project and moving a task into it.

async function write(op: OperationName, sql: string, params: (metadata: string) => unknown[]): Promise<void> {
  const metadata = operationMetadata(op);
  await db.writeTransaction((tx) => tx.execute(sql, params(metadata)));
}

/** Saves text as a new Inbox task, keeping the text exactly as typed as its original capture. */
export async function captureText(text: string): Promise<string> {
  const taskId = crypto.randomUUID();
  const now = new Date().toISOString();
  const metadata = operationMetadata(OperationName.captureText);
  await db.writeTransaction(async (tx) => {
    await tx.execute('INSERT INTO tasks (id, title, created_at, _metadata) VALUES (?, ?, ?, ?)', [taskId, titleFromCapture(text), now, metadata]);
    await tx.execute('INSERT INTO captures (id, task_id, text, captured_at, _metadata) VALUES (?, ?, ?, ?, ?)', [
      crypto.randomUUID(),
      taskId,
      text,
      now,
      metadata,
    ]);
  });
  return taskId;
}

export function renameTask(taskId: string, title: string) {
  return write(OperationName.renameTask, 'UPDATE tasks SET title = ?, _metadata = ? WHERE id = ?', (m) => [title, m, taskId]);
}

export function editTaskNote(taskId: string, note: string) {
  return write(OperationName.editTaskNote, 'UPDATE tasks SET note = ?, _metadata = ? WHERE id = ?', (m) => [note, m, taskId]);
}

/** The unfinished work that would be finished along with something. */
export interface Inside {
  unfinished: number;
  /** How many of those repeat, and would stop. */
  repeating: number;
}

/** The unfinished tasks beneath a task, as the server works them out. */
const openBeneath = (tx: Transaction, taskId: string) =>
  tx.getAll<{ id: string; repeat_mode: RepeatMode | null }>(
    // Nothing beneath a dropped or deleted task is still to do.
    `WITH RECURSIVE beneath(id) AS (
       SELECT id FROM tasks WHERE parent_id = ? AND dropped_at IS NULL AND deleted_at IS NULL
       UNION SELECT t.id FROM tasks t JOIN beneath b ON t.parent_id = b.id WHERE t.dropped_at IS NULL AND t.deleted_at IS NULL
     )
     SELECT id, repeat_mode FROM tasks WHERE id IN (SELECT id FROM beneath) AND id != ? AND completed_at IS NULL`,
    [taskId, taskId],
  );

/**
 * Completes a task and the unfinished tasks beneath it, in one operation; completing a repeating one creates its
 * next occurrence. With tasks beneath it and no `confirmed`, nothing is written and this says what there is.
 */
export function completeTask(taskId: string, confirmed = false): Promise<Inside | null> {
  const metadata = operationMetadata(OperationName.completeTask);
  const completedAt = new Date().toISOString();
  return db.writeTransaction(async (tx) => {
    const beneath = await openBeneath(tx, taskId);
    if (beneath.length > 0 && !confirmed) {
      const task = await tx.getOptional<{ repeat_mode: RepeatMode | null }>('SELECT repeat_mode FROM tasks WHERE id = ?', [taskId]);
      // A repeating task carries the repeats beneath it on in its next occurrence.
      return { unfinished: beneath.length, repeating: task?.repeat_mode ? 0 : beneath.filter((t) => t.repeat_mode).length };
    }
    // The task itself comes first: the server reads the operation from it.
    for (const id of [taskId, ...beneath.map((t) => t.id)]) {
      await tx.execute('UPDATE tasks SET completed_at = ?, _metadata = ? WHERE id = ?', [completedAt, metadata, id]);
    }
    await createSuccessor(tx, taskId, completedAt, metadata);
    return null;
  });
}

/** Makes a task repeat monthly, counting its dates in this device's time zone, or with null stops it repeating. */
export function setTaskRepeat(taskId: string, mode: RepeatMode | null) {
  return db.writeTransaction((tx) => setTaskRepeatIn(tx, taskId, mode, deviceTimeZone()));
}

export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export async function setTaskRepeatIn(tx: Transaction, taskId: string, mode: RepeatMode | null, timeZone: string) {
  await tx.execute('UPDATE tasks SET repeat_mode = ?, repeat_time_zone = ?, repeat_day = CASE WHEN ? IS NULL THEN NULL ELSE repeat_day END, _metadata = ? WHERE id = ?', [
    mode,
    mode === null ? null : timeZone,
    mode,
    operationMetadata(OperationName.setTaskRepeat),
    taskId,
  ]);
}

/**
 * Drops a task, or with `how` drops one occurrence of a repeating task: 'skip' creates the next, 'completely' ends
 * the repeat. A repeating task with no `how` is left alone and this answers true, so the user can be asked.
 */
export function dropTask(taskId: string, how?: 'skip' | 'completely'): Promise<boolean> {
  const droppedAt = new Date().toISOString();
  return db.writeTransaction(async (tx) => {
    const task = await tx.getOptional<{ repeat_mode: RepeatMode | null }>(
      'SELECT repeat_mode FROM tasks WHERE id = ? AND completed_at IS NULL AND dropped_at IS NULL',
      [taskId],
    );
    if (!task) return false;
    if (task.repeat_mode && !how) return true;
    const beneath = (await openBeneath(tx, taskId)).map((t) => t.id);
    const metadata = operationMetadata(how === 'skip' ? OperationName.skipTask : OperationName.dropTask, undefined, undefined, beneath);
    await tx.execute('UPDATE tasks SET dropped_at = ?, _metadata = ? WHERE id = ?', [droppedAt, metadata, taskId]);
    if (how === 'skip') await createSuccessor(tx, taskId, droppedAt, metadata);
    return false;
  });
}

/** What a deletion would take with it that the user might not expect. */
export interface Going {
  /** Tasks deleted besides the item asked for. */
  tasks: number;
  /** How many of those going, a task asked for included, have a repeat that would end. */
  repeating: number;
}

/** Selects `repeats`: whether a task's repeat is still running, so that deleting the task ends it. */
const repeatsColumn = '(repeat_mode IS NOT NULL AND completed_at IS NULL AND dropped_at IS NULL) AS repeats';

/**
 * Deletes a task and everything beneath it, in one operation. With anything beneath or a repeat to end, and no
 * `confirmed`, nothing is written and this says what would go.
 */
export function deleteTask(taskId: string, confirmed = false): Promise<Going | null> {
  const metadata = operationMetadata(OperationName.deleteTask);
  const deletedAt = new Date().toISOString();
  return db.writeTransaction(async (tx) => {
    const rows = await tx.getAll<{ id: string; repeats: number | null }>(
      `WITH RECURSIVE beneath(id) AS (
         SELECT id FROM tasks WHERE parent_id = ? AND deleted_at IS NULL
         UNION SELECT t.id FROM tasks t JOIN beneath b ON t.parent_id = b.id WHERE t.deleted_at IS NULL
       )
       SELECT id, ${repeatsColumn} FROM tasks WHERE id = ? OR id IN (SELECT id FROM beneath)`,
      [taskId, taskId],
    );
    const going = { tasks: rows.filter((t) => t.id !== taskId).length, repeating: rows.filter((t) => t.repeats).length };
    if ((going.tasks > 0 || going.repeating > 0) && !confirmed) return going;
    // The task itself comes first: the server reads the operation from it.
    for (const id of [taskId, ...rows.map((t) => t.id).filter((id) => id !== taskId)]) {
      await tx.execute('UPDATE tasks SET deleted_at = ?, _metadata = ? WHERE id = ?', [deletedAt, metadata, id]);
    }
    return null;
  });
}

/** What the user has agreed to, of what reopening a task may do beyond it. */
export interface Agreed {
  /** Keep a changed next occurrence alongside the reopened task. */
  keepChanged?: boolean;
  /** Restore what the task is in that has been dropped, which brings back everything inside it. */
  restoreAbove?: boolean;
}

/**
 * Marks a completed or dropped task unfinished again, and any completed or dropped task it is beneath, as the server
 * does. A reopened repeating task's untouched next occurrence is taken away. Where the user has not agreed to what
 * it would do (see `Agreed`), nothing is written and this says why.
 */
export function reopenTask(
  taskId: string,
  { keepChanged = false, restoreAbove = false }: Agreed = {},
): Promise<{ changed: { taskId: string; title: string } } | { restores: string } | null> {
  const metadata = operationMetadata(OperationName.reopenTask);
  return db.writeTransaction(async (tx) => {
    // The task, then each task above it, nearest first, and the project they are in.
    const chain: { id: string; title: string; parent_id: string | null; project_id: string | null; completed_at: string | null; dropped_at: string | null }[] = [];
    for (let id: string | null = taskId; id !== null && !chain.some((t) => t.id === id); ) {
      const row: (typeof chain)[number] | null = await tx.getOptional('SELECT id, title, parent_id, project_id, completed_at, dropped_at FROM tasks WHERE id = ?', [id]);
      if (!row) break;
      chain.push(row);
      id = row.parent_id;
    }
    const project = await tx.getOptional<{ id: string; name: string; completed_at: string | null; dropped_at: string | null }>(
      'SELECT id, name, completed_at, dropped_at FROM projects WHERE id = ?',
      [chain[0]?.project_id ?? null],
    );
    const outermost = (project?.dropped_at ? project.name : undefined) ?? chain.slice(1).findLast((t) => t.dropped_at !== null)?.title;
    if (outermost !== undefined && !restoreAbove) return { restores: outermost };
    const reopened = chain.filter((t) => t.completed_at !== null || t.dropped_at !== null);
    const removed: string[] = [];
    for (const { id, title } of reopened) {
      const successor = await reopenedSuccessor(tx, id);
      if (successor.kind === 'changed' && !keepChanged) return { changed: { taskId: id, title } };
      if (successor.kind === 'untouched') removed.push(...successor.taskIds);
    }
    if (project && (project.completed_at || project.dropped_at)) await reopenProjectIn(tx, project.id);
    for (const { id } of reopened) await tx.execute('UPDATE tasks SET completed_at = NULL, dropped_at = NULL, _metadata = ? WHERE id = ?', [metadata, id]);
    for (const id of removed) {
      await tx.execute('UPDATE task_tags SET _deleted = TRUE, _metadata = ? WHERE task_id = ?', [metadata, id]);
      await tx.execute('UPDATE tasks SET _deleted = TRUE, _metadata = ? WHERE id = ?', [metadata, id]);
    }
    return null;
  });
}

/** Defers a task (and the tasks beneath it) until a time, or with null stops deferring it. */
export function deferTask(taskId: string, deferUntil: string | null) {
  return write(OperationName.deferTask, 'UPDATE tasks SET defer_until = ?, _metadata = ? WHERE id = ?', (m) => [deferUntil, m, taskId]);
}

/** Sets a task's due date, or with null clears it. */
export function setTaskDue(taskId: string, dueAt: string | null) {
  return write(OperationName.setTaskDue, 'UPDATE tasks SET due_at = ?, _metadata = ? WHERE id = ?', (m) => [dueAt, m, taskId]);
}

/** Flags a task as one to do now, or with false takes its flag away. */
/** Reads the flag inside the write, so a second press before the row re-renders still undoes the first. */
export function toggleTaskFlag(taskId: string) {
  return db.writeTransaction(async (tx) => {
    const row = await tx.getOptional<{ flagged: number | null }>('SELECT flagged FROM tasks WHERE id = ?', [taskId]);
    if (!row) return;
    const flag = !row.flagged;
    const metadata = operationMetadata(flag ? OperationName.flagTask : OperationName.unflagTask);
    await tx.execute('UPDATE tasks SET flagged = ?, _metadata = ? WHERE id = ?', [flag ? 1 : 0, metadata, taskId]);
  });
}

export function reorderTask(taskId: string, position: string) {
  return write(OperationName.reorderTask, 'UPDATE tasks SET position = ?, _metadata = ? WHERE id = ?', (m) => [position, m, taskId]);
}

/**
 * Puts a task at the end of a project or single-action list, or (with null) takes it out of any. It leaves
 * its parent, and its own children, to any depth, go with it.
 */
export function moveTask(taskId: string, projectId: string | null) {
  return db.writeTransaction((tx) => moveTaskIn(tx, taskId, projectId, operationMetadata(OperationName.moveTask)));
}

export async function moveTaskIn(tx: Transaction, taskId: string, projectId: string | null, metadata: string) {
  let position: string | null = null;
  if (projectId !== null) {
    const { last } = await tx.get<{ last: string | null }>('SELECT max(position) AS last FROM tasks WHERE project_id = ? AND id != ?', [projectId, taskId]);
    position = positionBetween(last, null);
  }
  await tx.execute('UPDATE tasks SET project_id = ?, parent_id = NULL, position = ?, _metadata = ? WHERE id = ?', [projectId, position, metadata, taskId]);
  const descendants = await tx.getAll<{ id: string }>(
    `WITH RECURSIVE beneath(id) AS (SELECT id FROM tasks WHERE parent_id = ? UNION SELECT t.id FROM tasks t JOIN beneath b ON t.parent_id = b.id)
     SELECT id FROM beneath WHERE id != ?`,
    [taskId, taskId],
  );
  for (const { id } of descendants) {
    await tx.execute('UPDATE tasks SET project_id = ?, _metadata = ? WHERE id = ?', [projectId, metadata, id]);
  }
}

/**
 * Creates a project at the end of a folder (or the top level) and puts a task in it. They are two
 * operations, written together so neither is seen without the other.
 */
export function createProjectForTask(taskId: string, project: { id: string; name: string; folderId: string | null }) {
  return db.writeTransaction(async (tx) => {
    const { last } = await tx.get<{ last: string | null }>(
      'SELECT max(position) AS last FROM (SELECT position FROM folders WHERE parent_id IS ? UNION ALL SELECT position FROM projects WHERE folder_id IS ?)',
      [project.folderId, project.folderId],
    );
    await tx.execute('INSERT INTO projects (id, name, kind, folder_id, position, _metadata) VALUES (?, ?, ?, ?, ?, ?)', [
      project.id,
      project.name,
      ProjectKind.project,
      project.folderId,
      positionBetween(last, null),
      operationMetadata(OperationName.createProject),
    ]);
    await moveTaskIn(tx, taskId, project.id, operationMetadata(OperationName.moveTask));
  });
}

/** Puts a task beneath another in its project (or, with no parent, back at the top level); its children go with it. */
export function nestTask(taskId: string, parentId: string | null, position: string) {
  return write(OperationName.nestTask, 'UPDATE tasks SET parent_id = ?, position = ?, _metadata = ? WHERE id = ?', (m) => [
    parentId,
    position,
    m,
    taskId,
  ]);
}

/**
 * Adds a task, in a project at a position (beneath a parent task, if given; with no position, at the end of the
 * project) or, with no project, in the Inbox, with any tags, as one operation.
 */
export async function createTask(
  taskId: string,
  projectId: string | null,
  title: string,
  position: string | null,
  tagIds: readonly string[] = [],
  parentId: string | null = null,
) {
  const metadata = operationMetadata(OperationName.createTask);
  await db.writeTransaction(async (tx) => {
    let at = position;
    if (projectId !== null && at === null) {
      const { last } = await tx.get<{ last: string | null }>('SELECT max(position) AS last FROM tasks WHERE project_id = ? AND parent_id IS NULL', [projectId]);
      at = positionBetween(last, null);
    }
    await tx.execute('INSERT INTO tasks (id, title, project_id, parent_id, position, created_at, _metadata) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      taskId,
      title,
      projectId,
      parentId,
      at,
      new Date().toISOString(),
      metadata,
    ]);
    for (const tagId of tagIds) {
      await tx.execute('INSERT INTO task_tags (id, task_id, tag_id, _metadata) VALUES (?, ?, ?, ?)', [crypto.randomUUID(), taskId, tagId, metadata]);
    }
  });
}

export function createFolder(folderId: string, name: string, parentId: string | null, position: string) {
  return write(
    OperationName.createFolder,
    'INSERT INTO folders (id, name, parent_id, position, _metadata) VALUES (?, ?, ?, ?, ?)',
    (m) => [folderId, name, parentId, position, m],
  );
}

export function renameFolder(folderId: string, name: string) {
  return write(OperationName.renameFolder, 'UPDATE folders SET name = ?, _metadata = ? WHERE id = ?', (m) => [name, m, folderId]);
}

export function moveFolder(folderId: string, parentId: string | null, position: string) {
  return write(
    OperationName.moveFolder,
    'UPDATE folders SET parent_id = ?, position = ?, _metadata = ? WHERE id = ?',
    (m) => [parentId, position, m, folderId],
  );
}

/**
 * Deletes a folder if it is empty. A designation of it for an Actionable perspective is cleared. One with anything in
 * it is left alone, and this says whether all of that is completed or dropped projects, which are out of view.
 */
export function deleteFolder(folderId: string): Promise<{ onlyFinished: boolean } | null> {
  const metadata = operationMetadata(OperationName.deleteFolder);
  return db.writeTransaction(async (tx) => {
    const contents = await tx.getAll<{ finished: number }>(
      `SELECT 0 AS finished FROM folders WHERE parent_id = ? AND deleted_at IS NULL
       UNION ALL SELECT completed_at IS NOT NULL OR dropped_at IS NOT NULL FROM projects WHERE folder_id = ? AND deleted_at IS NULL`,
      [folderId, folderId],
    );
    if (contents.length > 0) return { onlyFinished: contents.every((item) => item.finished) };
    await tx.execute('UPDATE folders SET deleted_at = ?, _metadata = ? WHERE id = ?', [new Date().toISOString(), metadata, folderId]);
    for (const column of Object.values(scopeFolderColumn)) {
      await tx.execute(`UPDATE settings SET ${column} = NULL, _metadata = ? WHERE ${column} = ?`, [metadata, folderId]);
    }
    return null;
  });
}

export function createProject(projectId: string, name: string, kind: ProjectKind, folderId: string | null, position: string) {
  return write(
    OperationName.createProject,
    'INSERT INTO projects (id, name, kind, folder_id, position, _metadata) VALUES (?, ?, ?, ?, ?, ?)',
    (m) => [projectId, name, kind, folderId, position, m],
  );
}

export function renameProject(projectId: string, name: string) {
  return write(OperationName.renameProject, 'UPDATE projects SET name = ?, _metadata = ? WHERE id = ?', (m) => [name, m, projectId]);
}

export function moveProject(projectId: string, folderId: string | null, position: string) {
  return write(
    OperationName.moveProject,
    'UPDATE projects SET folder_id = ?, position = ?, _metadata = ? WHERE id = ?',
    (m) => [folderId, position, m, projectId],
  );
}

/** Defers a project, and every task in it, until a time, or with null stops deferring it. */
export function deferProject(projectId: string, deferUntil: string | null) {
  return write(OperationName.deferProject, 'UPDATE projects SET defer_until = ?, _metadata = ? WHERE id = ?', (m) => [deferUntil, m, projectId]);
}

/** Sets a project's due date, which every task in it is due by, or with null clears it. */
export function setProjectDue(projectId: string, dueAt: string | null) {
  return write(OperationName.setProjectDue, 'UPDATE projects SET due_at = ?, _metadata = ? WHERE id = ?', (m) => [dueAt, m, projectId]);
}

/** Pauses a project: it stays in the sidebar and can be edited, but none of its tasks is available until it is resumed. */
export function pauseProject(projectId: string) {
  return write(OperationName.pauseProject, 'UPDATE projects SET status = ?, _metadata = ? WHERE id = ?', (m) => [ProjectStatus.paused, m, projectId]);
}

export function resumeProject(projectId: string) {
  return write(OperationName.resumeProject, 'UPDATE projects SET status = ?, _metadata = ? WHERE id = ?', (m) => [ProjectStatus.active, m, projectId]);
}

/**
 * Completes a project and every unfinished task in it, in one operation. With any such tasks and no `confirmed`,
 * nothing is written and this says what there is.
 */
export function completeProject(projectId: string, confirmed = false): Promise<Inside | null> {
  const metadata = operationMetadata(OperationName.completeProject);
  const completedAt = new Date().toISOString();
  return db.writeTransaction(async (tx) => {
    if (!(await tx.getOptional('SELECT 1 FROM projects WHERE id = ? AND completed_at IS NULL AND dropped_at IS NULL', [projectId]))) return null;
    const open = await openIn(tx, projectId);
    if (open.length > 0 && !confirmed) return { unfinished: open.length, repeating: open.filter((t) => t.repeat_mode).length };
    // The project comes first: the server reads the operation from it.
    await tx.execute('UPDATE projects SET completed_at = ?, _metadata = ? WHERE id = ?', [completedAt, metadata, projectId]);
    for (const { id } of open) await tx.execute('UPDATE tasks SET completed_at = ?, _metadata = ? WHERE id = ?', [completedAt, metadata, id]);
    return null;
  });
}

/** Drops a project or single-action list, and with it, while it stays dropped, every task inside. */
export function dropProject(projectId: string) {
  return db.writeTransaction(async (tx) => {
    const beneath = (await openIn(tx, projectId)).map((t) => t.id);
    await tx.execute('UPDATE projects SET dropped_at = ?, _metadata = ? WHERE id = ? AND completed_at IS NULL AND dropped_at IS NULL', [
      new Date().toISOString(),
      operationMetadata(OperationName.dropProject, undefined, undefined, beneath),
      projectId,
    ]);
  });
}

/** The unfinished tasks in a project. */
const openIn = (tx: Transaction, projectId: string) =>
  tx.getAll<{ id: string; repeat_mode: RepeatMode | null }>(`SELECT t.id, t.repeat_mode FROM tasks t WHERE t.project_id = ? AND ${openCondition}`, [projectId]);

/** Brings back a completed or dropped project or single-action list. */
export function reopenProject(projectId: string) {
  return db.writeTransaction((tx) => reopenProjectIn(tx, projectId));
}

async function reopenProjectIn(tx: Transaction, projectId: string) {
  await tx.execute('UPDATE projects SET completed_at = NULL, dropped_at = NULL, _metadata = ? WHERE id = ?', [operationMetadata(OperationName.reopenProject), projectId]);
}

/**
 * Deletes a project or single-action list and every task in it, in one operation. With any tasks and no `confirmed`,
 * nothing is written and this says what would go.
 */
export function deleteProject(projectId: string, confirmed = false): Promise<Going | null> {
  const metadata = operationMetadata(OperationName.deleteProject);
  const deletedAt = new Date().toISOString();
  return db.writeTransaction(async (tx) => {
    const tasks = await tx.getAll<{ id: string; repeats: number | null }>(`SELECT id, ${repeatsColumn} FROM tasks WHERE project_id = ? AND deleted_at IS NULL`, [projectId]);
    if (tasks.length > 0 && !confirmed) return { tasks: tasks.length, repeating: tasks.filter((t) => t.repeats).length };
    // The project comes first: the server reads the operation from it.
    await tx.execute('UPDATE projects SET deleted_at = ?, _metadata = ? WHERE id = ?', [deletedAt, metadata, projectId]);
    for (const { id } of tasks) await tx.execute('UPDATE tasks SET deleted_at = ?, _metadata = ? WHERE id = ?', [deletedAt, metadata, id]);
    return null;
  });
}

export function createTag(tagId: string, name: string, parentId: string | null, position: string) {
  return write(OperationName.createTag, 'INSERT INTO tags (id, name, parent_id, position, _metadata) VALUES (?, ?, ?, ?, ?)', (m) => [
    tagId,
    name,
    parentId,
    position,
    m,
  ]);
}

export function renameTag(tagId: string, name: string) {
  return write(OperationName.renameTag, 'UPDATE tags SET name = ?, _metadata = ? WHERE id = ?', (m) => [name, m, tagId]);
}

export function moveTag(tagId: string, parentId: string | null, position: string) {
  return write(OperationName.moveTag, 'UPDATE tags SET parent_id = ?, position = ?, _metadata = ? WHERE id = ?', (m) => [
    parentId,
    position,
    m,
    tagId,
  ]);
}

/**
 * Deletes a tag and every tag beneath it, taking them off their tasks, in one operation. With tags beneath and no
 * `confirmed`, nothing is written and this says how many.
 */
export function deleteTag(tagId: string, confirmed = false): Promise<number | null> {
  const metadata = operationMetadata(OperationName.deleteTag);
  const deletedAt = new Date().toISOString();
  return db.writeTransaction(async (tx) => {
    const beneath = await tx.getAll<{ id: string }>(
      `WITH RECURSIVE beneath(id) AS (
         SELECT id FROM tags WHERE parent_id = ? AND deleted_at IS NULL
         UNION SELECT t.id FROM tags t JOIN beneath b ON t.parent_id = b.id WHERE t.deleted_at IS NULL
       )
       SELECT id FROM beneath WHERE id != ?`,
      [tagId, tagId],
    );
    if (beneath.length > 0 && !confirmed) return beneath.length;
    // The tag itself comes first: the server reads the operation from it.
    for (const id of [tagId, ...beneath.map((t) => t.id)]) {
      await tx.execute('UPDATE tags SET deleted_at = ?, _metadata = ? WHERE id = ?', [deletedAt, metadata, id]);
      await tx.execute('UPDATE task_tags SET _deleted = TRUE, _metadata = ? WHERE tag_id = ?', [metadata, id]);
      await tx.execute(`UPDATE settings SET ${peopleTagColumn} = NULL, _metadata = ? WHERE ${peopleTagColumn} = ?`, [metadata, id]);
    }
    return null;
  });
}

export function tagTask(taskId: string, tagId: string) {
  return write(OperationName.tagTask, 'INSERT INTO task_tags (id, task_id, tag_id, _metadata) VALUES (?, ?, ?, ?)', (m) => [
    crypto.randomUUID(),
    taskId,
    tagId,
    m,
  ]);
}

/** Deleting through _deleted lets the delete carry its operation, which a plain DELETE cannot. */
export function untagTask(taskId: string, tagId: string) {
  return write(OperationName.untagTask, 'UPDATE task_tags SET _deleted = TRUE, _metadata = ? WHERE task_id = ? AND tag_id = ?', (m) => [
    m,
    taskId,
    tagId,
  ]);
}

/** Chooses the folder an Actionable perspective shows, or with null none. */
export function designateFolder(scope: FolderScope, folderId: string | null) {
  return write(OperationName.designateFolder, `UPDATE settings SET ${scopeFolderColumn[scope]} = ?, _metadata = ? WHERE id = ?`, (m) => [folderId, m, settingsId]);
}

export function designatePeopleTag(tagId: string | null) {
  return write(OperationName.designatePeopleTag, `UPDATE settings SET ${peopleTagColumn} = ?, _metadata = ? WHERE id = ?`, (m) => [tagId, m, settingsId]);
}
