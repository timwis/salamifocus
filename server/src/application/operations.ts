import { captureProblem, normaliseNote, normaliseTitle, OperationName, positionProblem, titleFromCapture, titleFromTranscript, titleProblem } from '@salamifocus/domain';
import * as args from './arguments.ts';
import { resolveConflict } from './conflicts.ts';
import { importOmniFocus } from './import.ts';
import type { Mutations, Row } from './mutations.ts';
import { checkOpenProject, organisationOperations } from './organisation.ts';
import { Rejection } from './rejection.ts';
import { keepUnseen, moveChildren, nearestOpenPlace, positionIn, putBackIn, raiseFinished, raiseLanded, raiseReopened } from './containers.ts';
import { checkParent, nestTask } from './prerequisites.ts';
import { completeDeleted, editDeleted, undoDeletion } from './undeletion.ts';
import { beneathOf, createSuccessor, removeTasks, untouchedSuccessor, setTaskRepeat } from './recurrence.ts';
import { designateFolder, designatePeopleTag } from './settings.ts';
import { addTaskTag, raiseTagDeleted, tagOperations } from './tags.ts';

export interface OperationDefinition<A> {
  name: OperationName;
  parse(input: unknown, now: string): A;
  apply(mutations: Mutations, input: A): Promise<void>;
}

export interface CaptureTextArgs {
  taskId: string;
  captureId: string;
  text: string;
  capturedAt: string;
}

export const captureText: OperationDefinition<CaptureTextArgs> = {
  name: OperationName.captureText,
  parse(input, now) {
    const a = args.record(input);
    return {
      taskId: args.uuid(a, 'taskId'),
      captureId: args.uuid(a, 'captureId'),
      text: args.text(a, 'text'),
      capturedAt: args.timestamp(a, 'capturedAt', now),
    };
  },
  async apply(mutations, { taskId, captureId, text, capturedAt }) {
    const problem = captureProblem(text);
    if (problem) throw new Rejection('empty_capture', problem);
    if ((await mutations.exists('task', taskId)) || (await mutations.exists('capture', captureId))) {
      throw new Rejection('already_exists', 'Something with that id already exists.');
    }
    await mutations.create('task', taskId, { title: titleFromCapture(text), created_at: capturedAt });
    await mutations.create('capture', captureId, { task_id: taskId, text, captured_at: capturedAt });
  },
};

export interface CaptureVoiceArgs {
  taskId: string;
  captureId: string;
  /** The placeholder the client titled the task with, until the words are known. */
  title: string;
  recordingType: string;
  capturedAt: string;
}

const recordingTypes = ['audio/aac'];

/** Records that something was said. The recording itself is not part of the operation. */
export const captureVoice: OperationDefinition<CaptureVoiceArgs> = {
  name: OperationName.captureVoice,
  parse(input, now) {
    const a = args.record(input);
    return {
      taskId: args.uuid(a, 'taskId'),
      captureId: args.uuid(a, 'captureId'),
      title: args.text(a, 'title'),
      recordingType: args.text(a, 'recordingType'),
      capturedAt: args.timestamp(a, 'capturedAt', now),
    };
  },
  async apply(mutations, { taskId, captureId, title, recordingType, capturedAt }) {
    const problem = titleProblem(title);
    if (problem) throw new Rejection('invalid_title', problem);
    if (!recordingTypes.includes(recordingType)) {
      throw new Rejection('invalid_arguments', `recordingType must be ${recordingTypes.join(' or ')}.`);
    }
    if ((await mutations.exists('task', taskId)) || (await mutations.exists('capture', captureId))) {
      throw new Rejection('already_exists', 'Something with that id already exists.');
    }
    await mutations.create('task', taskId, { title: normaliseTitle(title), created_at: capturedAt });
    await mutations.create('capture', captureId, { task_id: taskId, recording_type: recordingType, captured_at: capturedAt });
  },
};

export interface ReceiveRecordingArgs {
  captureId: string;
  size: number;
  sha256: string;
}

/**
 * Records that the server holds all of a voice capture's recording. It is not written by a client's sync queue: the
 * recordings endpoint applies it once the uploaded audio is stored and checked.
 */
export const receiveRecording: OperationDefinition<ReceiveRecordingArgs> = {
  name: OperationName.receiveRecording,
  parse(input) {
    const a = args.record(input);
    const size = a.size;
    const sha256 = args.text(a, 'sha256');
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new Rejection('invalid_arguments', 'size must be a number of bytes.');
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Rejection('invalid_arguments', 'sha256 must be a hexadecimal SHA-256 digest.');
    return { captureId: args.uuid(a, 'captureId'), size, sha256 };
  },
  async apply(mutations, { captureId, size, sha256 }) {
    const capture = await mutations.read('capture', captureId);
    if (!capture?.recording_type) throw new Rejection('not_found', 'There is no voice capture with that id.');
    if (await mutations.exists('recording', captureId)) throw new Rejection('already_exists', 'That recording has already been received.');
    await mutations.create('recording', captureId, { size, sha256, received_at: mutations.now });
  },
};

/** A voice capture whose recording the server holds, which is all that can be transcribed. */
async function receivedVoiceCapture(mutations: Mutations, captureId: string): Promise<Row> {
  const capture = await mutations.read('capture', captureId);
  if (!capture?.recording_type || !(await mutations.exists('recording', captureId))) {
    throw new Rejection('not_found', 'There is no voice capture with that id whose recording has arrived.');
  }
  return capture;
}

/** The voice capture's transcription so far, refusing if its transcript has already been recorded. */
async function untranscribed(mutations: Mutations, captureId: string): Promise<Row | null> {
  const transcription = await mutations.read('transcription', captureId);
  if (transcription?.text != null) throw new Rejection('already_exists', 'That recording has already been transcribed.');
  return transcription;
}

export interface TranscribeRecordingArgs {
  captureId: string;
  text: string;
}

/**
 * Records what a voice capture's recording was heard to say as its original transcript. Its task takes the
 * transcript as its title unless the title has been changed since it was captured, or nothing was heard. Applied by
 * the server's transcription worker, never through a client's sync queue.
 */
export const transcribeRecording: OperationDefinition<TranscribeRecordingArgs> = {
  name: OperationName.transcribeRecording,
  parse(input) {
    const a = args.record(input);
    return { captureId: args.uuid(a, 'captureId'), text: args.text(a, 'text').trim() };
  },
  async apply(mutations, { captureId, text }) {
    const capture = await receivedVoiceCapture(mutations, captureId);
    const failed = await untranscribed(mutations, captureId);
    if (failed) await mutations.update('transcription', captureId, { text, transcribed_at: mutations.now, failure: null, failed_at: null });
    else await mutations.create('transcription', captureId, { text, transcribed_at: mutations.now });

    const title = titleFromTranscript(text);
    if (!title) return;
    const taskId = capture.task_id as string;
    // Locked first, so a rename applied at the same moment is either seen here or applied after, and kept.
    await mutations.read('task', taskId);
    if (!(await mutations.changed('task', taskId, 'title'))) await mutations.update('task', taskId, { title });
  },
};

export interface FailTranscriptionArgs {
  captureId: string;
  reason: string;
}

/** Records that transcribing a voice capture's recording has failed for now, and why. Applied by the server only. */
export const failTranscription: OperationDefinition<FailTranscriptionArgs> = {
  name: OperationName.failTranscription,
  parse(input) {
    const a = args.record(input);
    // Well formed, as a cut through an emoji leaves half of it, which Postgres refuses in JSON.
    const reason = args.text(a, 'reason').trim().slice(0, 500).toWellFormed();
    return { captureId: args.uuid(a, 'captureId'), reason: reason || 'Transcription failed.' };
  },
  async apply(mutations, { captureId, reason }) {
    await receivedVoiceCapture(mutations, captureId);
    const failed = await untranscribed(mutations, captureId);
    if (failed) await mutations.update('transcription', captureId, { failure: reason, failed_at: mutations.now });
    else await mutations.create('transcription', captureId, { failure: reason, failed_at: mutations.now });
  },
};

export interface RenameTaskArgs {
  taskId: string;
  title: string;
}

export const renameTask: OperationDefinition<RenameTaskArgs> = {
  name: OperationName.renameTask,
  parse(input) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), title: args.text(a, 'title') };
  },
  async apply(mutations, { taskId, title }) {
    const problem = titleProblem(title);
    if (problem) throw new Rejection('invalid_title', problem);
    await mutations.edit('task', taskId, { title: normaliseTitle(title) });
  },
};

export interface CreateTaskArgs {
  taskId: string;
  projectId: string | null;
  /** The task it is a prerequisite of, in the same project, or null. */
  parentId: string | null;
  title: string;
  position: string | null;
  createdAt: string;
  /** Tags to put on the task, each with the id of its link. */
  tags: { taskTagId: string; tagId: string }[];
}

/**
 * Adds a task, with any tags, as one operation. Like any task, it waits in
 * the Inbox until it has both a project and a tag. One a device put in
 * something finished or deleted elsewhere goes to the nearest open place.
 */
export const createTask: OperationDefinition<CreateTaskArgs> = {
  name: OperationName.createTask,
  parse(input, now) {
    const a = args.record(input);
    const tags = a.tags === undefined ? [] : a.tags;
    if (!Array.isArray(tags)) throw new Rejection('invalid_arguments', 'tags must be a list.');
    return {
      taskId: args.uuid(a, 'taskId'),
      projectId: args.nullableUuid(a, 'projectId') ?? null,
      parentId: args.nullableUuid(a, 'parentId') ?? null,
      title: args.text(a, 'title'),
      position: a.position === undefined || a.position === null ? null : args.text(a, 'position'),
      createdAt: args.timestamp(a, 'createdAt', now),
      tags: tags.map((link) => {
        const l = args.record(link);
        return { taskTagId: args.uuid(l, 'taskTagId'), tagId: args.uuid(l, 'tagId') };
      }),
    };
  },
  async apply(mutations, { taskId, projectId, parentId, title, position, createdAt, tags }) {
    const badTitle = titleProblem(title);
    if (badTitle) throw new Rejection('invalid_title', badTitle);
    if (projectId !== null) {
      const badPosition = position === null ? 'A task in a project needs a position.' : positionProblem(position);
      if (badPosition) throw new Rejection('invalid_position', badPosition);
    } else if (position !== null) {
      throw new Rejection('invalid_position', 'Only tasks in a project have a position.');
    }
    if (await mutations.exists('task', taskId)) throw new Rejection('already_exists', 'Something with that id already exists.');
    const meant = { projectId, parentId };
    // So that nothing it goes in is finished or deleted meanwhile.
    if (projectId !== null || parentId !== null) await mutations.lock('task-hierarchy');
    const place = mutations.performed.shown ? await nearestOpenPlace(mutations, meant) : { ...meant, closed: null, after: null };
    if (!mutations.performed.shown) {
      if (projectId !== null) await checkOpenProject(mutations, projectId);
      if (parentId !== null) await checkParent(mutations, projectId, parentId);
    }
    const landed = { ...place, position: place.closed ? await positionIn(mutations, place, place.after) : position };
    await mutations.create('task', taskId, {
      title: normaliseTitle(title),
      project_id: landed.projectId,
      ...(landed.parentId !== null ? { parent_id: landed.parentId } : {}),
      position: landed.position,
      created_at: createdAt,
    });
    await raiseLanded(mutations, taskId, { ...meant, position }, landed);
    for (const link of tags) {
      // A tag deleted on another device is left off rather than losing the task with it; it waits in the Inbox.
      if ((await mutations.read('tag', link.tagId))?.deleted_at) {
        if (mutations.performed.shown) await raiseTagDeleted(mutations, taskId, link);
        continue;
      }
      await addTaskTag(mutations, taskId, link);
    }
  },
};

export interface EditTaskNoteArgs {
  taskId: string;
  note: string;
}

export const editTaskNote: OperationDefinition<EditTaskNoteArgs> = {
  name: OperationName.editTaskNote,
  parse(input) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), note: args.text(a, 'note') };
  },
  async apply(mutations, { taskId, note }) {
    await mutations.edit('task', taskId, { note: normaliseNote(note) });
  },
};

export interface CompleteTaskArgs {
  taskId: string;
  completedAt: string;
  /** The unfinished tasks beneath it that the user agreed to complete with it, or undefined for whatever is there (see `keepUnseen`). */
  beneath: string[] | undefined;
}

/**
 * Completes a task, and with it the unfinished tasks beneath it; any repeats among those end there. Completing a
 * repeating task creates its next occurrence. A client asks the user before completing anything beneath.
 */
export const completeTask: OperationDefinition<CompleteTaskArgs> = {
  name: OperationName.completeTask,
  parse(input, now) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), completedAt: args.timestamp(a, 'completedAt', now), beneath: args.optionalUuids(a, 'beneath') };
  },
  async apply(mutations, { taskId, completedAt, beneath }) {
    await mutations.lock('task-hierarchy');
    const task = await mutations.read('task', taskId);
    if (!task) throw new Rejection('not_found', 'That task no longer exists.');
    // Completed on two devices (or dropped or deleted on the other): the first stands, and creates the one next occurrence.
    const closing = { entity: 'task', row: task, end: 'completed_at', at: completedAt } as const;
    if (task.completed_at !== null || task.dropped_at !== null) return raiseFinished(mutations, closing);
    if (task.deleted_at !== null) return completeDeleted(mutations, closing, beneath);
    await keepUnseen(mutations, closing, beneath);
    const tasks = await mutations.list('task', { column: 'project_id', value: task.project_id as string | null });
    for (const t of beneathOf(taskId, tasks, (t) => t.dropped_at === null && t.deleted_at === null)) {
      if (t.completed_at === null) await mutations.update('task', t.id as string, { completed_at: completedAt });
    }
    await mutations.update('task', taskId, { completed_at: completedAt });
    await createSuccessor(mutations, task, completedAt);
  },
};

export interface DropTaskArgs {
  taskId: string;
  droppedAt: string;
  /** The unfinished tasks beneath it on the device, or undefined to drop whatever is there (see `keepUnseen`). */
  beneath: string[] | undefined;
}

const parseDrop = (input: unknown, now: string): DropTaskArgs => {
  const a = args.record(input);
  return { taskId: args.uuid(a, 'taskId'), droppedAt: args.timestamp(a, 'droppedAt', now), beneath: args.optionalUuids(a, 'beneath') };
};

/** Marks a task dropped, unless it is already completed, dropped or deleted, returning the task when it did. */
async function markDropped(mutations: Mutations, { taskId, droppedAt, beneath }: DropTaskArgs): Promise<Row | null> {
  await mutations.lock('task-hierarchy');
  const task = await mutations.read('task', taskId);
  if (!task) throw new Rejection('not_found', 'That task no longer exists.');
  const closing = { entity: 'task', row: task, end: 'dropped_at', at: droppedAt } as const;
  if (task.completed_at !== null || task.dropped_at !== null) {
    await raiseFinished(mutations, closing);
    return null;
  }
  if (task.deleted_at !== null) {
    await editDeleted(mutations, 'task', task, { dropped_at: droppedAt });
    return null;
  }
  await keepUnseen(mutations, closing, beneath);
  await mutations.update('task', taskId, { dropped_at: droppedAt });
  return task;
}

/** Drops a task: decided against, without being done. The tasks beneath it count as dropped with it, and a repeat ends. */
export const dropTask: OperationDefinition<DropTaskArgs> = {
  name: OperationName.dropTask,
  parse: parseDrop,
  async apply(mutations, input) {
    await markDropped(mutations, input);
  },
};

/** Drops one occurrence of a repeating task and creates the next, as completing it would. */
export const skipTask: OperationDefinition<DropTaskArgs> = {
  name: OperationName.skipTask,
  parse: parseDrop,
  async apply(mutations, input) {
    const task = await markDropped(mutations, input);
    if (task) await createSuccessor(mutations, task, input.droppedAt);
  },
};

export interface DeleteTaskArgs {
  taskId: string;
  deletedAt: string;
  /** The tasks beneath it that the user agreed to delete with it, or undefined for whatever is there (see `keepUnseen`). */
  beneath: string[] | undefined;
}

/**
 * Deletes a task and what is beneath it: no view shows them again, but they are kept, with this operation in each
 * one's history. A client asks the user first when there is anything beneath.
 */
export const deleteTask: OperationDefinition<DeleteTaskArgs> = {
  name: OperationName.deleteTask,
  parse(input, now) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), deletedAt: args.timestamp(a, 'deletedAt', now), beneath: args.optionalUuids(a, 'beneath') };
  },
  async apply(mutations, { taskId, deletedAt, beneath }) {
    await mutations.lock('task-hierarchy');
    const task = await mutations.read('task', taskId);
    if (!task) throw new Rejection('not_found', 'That task no longer exists.');
    if (task.deleted_at !== null) return;
    await keepUnseen(mutations, { entity: 'task', row: task, end: 'deleted_at', at: deletedAt }, beneath);
    const tasks = await mutations.list('task', { column: 'project_id', value: task.project_id as string | null });
    for (const t of [task, ...beneathOf(taskId, tasks, (t) => t.deleted_at === null)]) {
      await mutations.markDeleted('task', t, deletedAt);
    }
  },
};

export interface ReopenTaskArgs {
  taskId: string;
  /** The tasks reopened on the device, or undefined to bring back what it is in without telling the user. */
  reopened: string[] | undefined;
}

/**
 * Marks a completed or dropped task unfinished again, and with it any completed or dropped task it is beneath, since
 * a task cannot be done while one of its prerequisites is not, or inside something dropped; a completed or dropped
 * project it is in is brought back too. The tasks beneath it stay as they are, and any moved out when it was finished
 * go back. Each completion stays in its task's history. A reopened repeating task's next occurrence is taken away if
 * nothing has been done to it since; otherwise both are kept (a client asks the user first).
 */
export const reopenTask: OperationDefinition<ReopenTaskArgs> = {
  name: OperationName.reopenTask,
  parse(input) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), reopened: args.optionalUuids(a, 'reopened') };
  },
  async apply(mutations, { taskId, reopened: known }) {
    await mutations.lock('task-hierarchy');
    const task = await mutations.read('task', taskId);
    if (!task) throw new Rejection('not_found', 'That task no longer exists.');
    if (task.deleted_at !== null) return editDeleted(mutations, 'task', task, { completed_at: null, dropped_at: null });
    const chain = [task];
    const seen = new Set([taskId]);
    for (let parentId = task.parent_id as string | null; parentId !== null && !seen.has(parentId); ) {
      seen.add(parentId);
      const parent = await mutations.read('task', parentId);
      if (!parent) break;
      chain.push(parent);
      parentId = parent.parent_id as string | null;
    }
    // Nothing left to reopen when another device has done it already.
    const reopened = chain.filter((t) => t.completed_at !== null || t.dropped_at !== null);
    const projectId = task.project_id as string | null;
    if (known) {
      for (const t of reopened) if (!known.includes(t.id as string)) await raiseReopened(mutations, 'task', t, taskId);
      // A device reopens a project it knows to be finished in an operation of its own, before this one.
      const project = projectId === null ? null : await mutations.read('project', projectId);
      if (project) await raiseReopened(mutations, 'project', project, taskId);
    }
    if (projectId !== null) await mutations.update('project', projectId, { completed_at: null, dropped_at: null });
    // Each next occurrence is compared with what its completion made before any is taken away, as the client does,
    // since taking one away changes what the tasks above it would have copied.
    const removed = [];
    for (const t of reopened) removed.push(...(await untouchedSuccessor(mutations, t)));
    for (const t of reopened) await mutations.update('task', t.id as string, { completed_at: null, dropped_at: null });
    await removeTasks(mutations, removed);
    await putBackIn(mutations, new Set([...reopened.map((t) => t.id as string), ...(projectId === null ? [] : [projectId])]));
  },
};

export interface DeferTaskArgs {
  taskId: string;
  /** When the task comes back to attention, or null to stop deferring it. */
  deferUntil: string | null;
}

/** Sets when a task (and every task beneath it) becomes available again. Separate from any due date. */
export const deferTask: OperationDefinition<DeferTaskArgs> = {
  name: OperationName.deferTask,
  parse(input) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), deferUntil: args.nullableTime(a, 'deferUntil') };
  },
  async apply(mutations, { taskId, deferUntil }) {
    await mutations.edit('task', taskId, { defer_until: deferUntil });
  },
};

export interface SetTaskDueArgs {
  taskId: string;
  /** The task's deadline, or null for none. */
  dueAt: string | null;
}

/** Sets or clears a task's due date. It never changes whether the task can be worked on. */
export const setTaskDue: OperationDefinition<SetTaskDueArgs> = {
  name: OperationName.setTaskDue,
  parse(input) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), dueAt: args.nullableTime(a, 'dueAt') };
  },
  async apply(mutations, { taskId, dueAt }) {
    await mutations.edit('task', taskId, { due_at: dueAt });
  },
};

export interface FlagTaskArgs {
  taskId: string;
}

/** Marks a task as one the user intends to do now. The flag stays while the task is deferred or blocked. */
export const flagTask: OperationDefinition<FlagTaskArgs> = {
  name: OperationName.flagTask,
  parse(input) {
    return { taskId: args.uuid(args.record(input), 'taskId') };
  },
  async apply(mutations, { taskId }) {
    await mutations.edit('task', taskId, { flagged: true });
  },
};

export const unflagTask: OperationDefinition<FlagTaskArgs> = {
  name: OperationName.unflagTask,
  parse(input) {
    return { taskId: args.uuid(args.record(input), 'taskId') };
  },
  async apply(mutations, { taskId }) {
    await mutations.edit('task', taskId, { flagged: false });
  },
};

export interface ReorderTaskArgs {
  taskId: string;
  position: string;
}

/** Moves a task among its siblings. The order is presentation only and implies no sequence. */
export const reorderTask: OperationDefinition<ReorderTaskArgs> = {
  name: OperationName.reorderTask,
  parse(input) {
    const a = args.record(input);
    return { taskId: args.uuid(a, 'taskId'), position: args.text(a, 'position') };
  },
  async apply(mutations, { taskId, position }) {
    const problem = positionProblem(position);
    if (problem) throw new Rejection('invalid_position', problem);
    await mutations.edit('task', taskId, { position });
  },
};

export interface MoveTaskArgs {
  taskId: string;
  /** The project or single-action list to move into, or null to take the task out of any. */
  projectId: string | null;
  /** Its place among the project's tasks, or undefined to keep the one it has. */
  position: string | null | undefined;
}

/** Puts a task in a project or single-action list, or takes it out of one, at the top level; its children go with it. */
export const moveTask: OperationDefinition<MoveTaskArgs> = {
  name: OperationName.moveTask,
  parse(input) {
    const a = args.record(input);
    const projectId = args.nullableUuid(a, 'projectId');
    if (projectId === undefined) throw new Rejection('invalid_arguments', 'A move needs a project, or null for none.');
    return {
      taskId: args.uuid(a, 'taskId'),
      projectId,
      position: a.position === undefined ? undefined : a.position === null ? null : args.text(a, 'position'),
    };
  },
  async apply(mutations, { taskId, projectId, position }) {
    await mutations.lock('task-hierarchy');
    const task = await mutations.read('task', taskId);
    if (!task || (task.deleted_at !== null && !mutations.performed.shown)) throw new Rejection('not_found', 'That task no longer exists.');
    // Its own prerequisites, to any depth, go wherever it goes.
    const moveTo = async (at: string | null) => {
      await mutations.edit('task', taskId, { project_id: projectId, parent_id: null, position: at });
      await moveChildren(mutations, taskId, task.project_id as string | null, projectId);
    };
    if (projectId === null) {
      if (position) throw new Rejection('invalid_position', 'Only tasks in a project have a position.');
      return moveTo(null);
    }
    const next = position === undefined ? (task.position as string | null) : position;
    const badPosition = next === null ? 'A task in a project needs a position.' : positionProblem(next);
    if (badPosition) throw new Rejection('invalid_position', badPosition);
    await checkOpenProject(mutations, projectId);
    await moveTo(next);
  },
};

const definitions = [captureText, captureVoice, receiveRecording, transcribeRecording, failTranscription, renameTask, createTask, editTaskNote, completeTask, dropTask, skipTask, deleteTask, reopenTask, deferTask, setTaskDue, flagTask, unflagTask, setTaskRepeat, reorderTask, moveTask, nestTask, ...organisationOperations, ...tagOperations, designateFolder, designatePeopleTag, resolveConflict, undoDeletion, importOmniFocus] as OperationDefinition<unknown>[];

export function findOperation(name: string): OperationDefinition<unknown> | undefined {
  return definitions.find((definition) => definition.name === name);
}
