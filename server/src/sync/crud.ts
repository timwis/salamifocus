import {
  FolderScope,
  normaliseName,
  normaliseNote,
  normaliseTitle,
  OperationName,
  peopleTagColumn,
  ProjectStatus,
  scopeFolderColumn,
  settingsId,
  type ChangeView,
} from '@salamifocus/domain';
import { isUuid } from '../application/arguments.ts';
import { tables, type Row } from '../application/mutations.ts';

/** One row change from a PowerSync client's upload queue, as the clients send it. */
export interface CrudEntry {
  op: 'PUT' | 'PATCH' | 'DELETE';
  table: string;
  id: string;
  data?: Record<string, unknown> | null;
  old?: Record<string, unknown> | null;
  metadata?: string | null;
}

export interface SubmittedOperation {
  opId: string;
  name: string;
  /** When the client says it was performed, if it does. */
  performedAt: string | null;
  args: unknown;
  /** What each row held on the client before the operation, as far as it says, by id. */
  seen: Record<string, Row>;
  /** What it changed on the client, leaving out what followed from that elsewhere. */
  attempted: ChangeView[];
  submitted: CrudEntry[];
  invalid?: { code: string; reason: string };
}

class Malformed extends Error {}

/**
 * Turns the row changes of one client transaction back into the logical
 * operations that produced them. Clients tag every row they write with the
 * operation's id and name, so the rows of one operation can be regrouped and
 * checked against the shape that operation is allowed to have.
 */
export function operationsFromCrud(entries: CrudEntry[]): SubmittedOperation[] {
  const groups: (Metadata & { entries: CrudEntry[] })[] = [];
  for (const entry of entries) {
    const metadata = readMetadata(entry.metadata);
    const { opId } = metadata;
    const last = groups.at(-1);
    if (last && opId !== null && last.opId === opId) last.entries.push(entry);
    else groups.push({ ...metadata, entries: [entry] });
  }

  return groups.map(({ opId, name, performedAt, beneath, entries: group }) => {
    const base = { opId: opId ?? `unidentified:${crypto.randomUUID()}`, name: name ?? 'unknown', performedAt, seen: seenIn(group), attempted: attemptedIn(group), submitted: group };
    if (opId === null || name === null) {
      return { ...base, args: null, invalid: { code: 'missing_metadata', reason: 'The change was not tagged with an operation.' } };
    }
    const translate = translators[name];
    if (!translate) return { ...base, args: null };
    try {
      return { ...base, args: translate(group, beneath) };
    } catch (error) {
      if (!(error instanceof Malformed)) throw error;
      return { ...base, args: null, invalid: { code: 'malformed_operation', reason: error.message } };
    }
  });
}

function seenIn(entries: CrudEntry[]): Record<string, Row> {
  return Object.fromEntries(entries.flatMap(({ id, old }) => (old && typeof old === 'object' ? [[id, asKept(old)]] : [])));
}

const items = ['task', 'project', 'folder', 'tag', 'setting', 'task_tag'];

/** The row an operation is about, which comes first, with any tags given to a new task. */
function attemptedIn(entries: CrudEntry[]): ChangeView[] {
  return entries.flatMap(({ op, table, id, data, old }, index): ChangeView[] => {
    const entity = items.find((name) => tables[name as keyof typeof tables] === table);
    if (!entity || !isUuid(id) || (index > 0 && !(op === 'PUT' && entity === 'task_tag'))) return [];
    const after = op === 'DELETE' ? null : asKept(data ?? {});
    const before = op === 'PUT' ? null : asKept(old ?? {});
    const changed = before && after ? Object.fromEntries(Object.keys(after).map((column) => [column, before[column] ?? null])) : before;
    return [{ entity, entityId: id, kind: op === 'PUT' ? 'create' : op === 'PATCH' ? 'update' : 'delete', before: changed, after }];
  });
}

/** A client's copy of a row, as the server would keep it, for comparing the two. */
function asKept(row: Record<string, unknown>): Row {
  return Object.fromEntries(
    Object.entries(row).map(([column, value]): [string, Row[string]] => {
      if (column === 'flagged') return [column, Boolean(value)];
      if (column === 'status') return [column, (value as string | null) ?? ProjectStatus.active];
      if (column === 'note') return [column, normaliseNote(String(value ?? ''))];
      if (typeof value !== 'string') return [column, value as Row[string]];
      if (column === 'title') return [column, normaliseTitle(value)];
      if (column === 'name') return [column, normaliseName(value)];
      const isTime = (column.endsWith('_at') || column === 'defer_until') && !Number.isNaN(Date.parse(value));
      return [column, isTime ? new Date(value).toISOString() : value];
    }),
  );
}

interface Metadata {
  opId: string | null;
  name: string | null;
  performedAt: string | null;
  beneath: string[] | undefined;
}

function readMetadata(metadata: string | null | undefined): Metadata {
  const none = { opId: null, name: null, performedAt: null, beneath: undefined };
  if (!metadata) return none;
  try {
    const parsed = JSON.parse(metadata);
    return {
      opId: typeof parsed?.op_id === 'string' && parsed.op_id !== '' ? parsed.op_id : null,
      name: typeof parsed?.op === 'string' ? parsed.op : null,
      performedAt: typeof parsed?.at === 'string' && !Number.isNaN(Date.parse(parsed.at)) ? new Date(parsed.at).toISOString() : null,
      beneath: Array.isArray(parsed?.beneath) ? parsed.beneath : undefined,
    };
  } catch {
    return none;
  }
}

function single(entries: CrudEntry[], op: CrudEntry['op'], table: string): CrudEntry {
  const matching = entries.filter((e) => e.op === op && e.table === table);
  if (matching.length !== 1) throw new Malformed(`Expected one ${op} on ${table}.`);
  return matching[0]!;
}

function onlyColumns(entry: CrudEntry, allowed: string[]): Record<string, unknown> {
  const data = entry.data ?? {};
  // An insert may list columns the operation does not set as null.
  const unexpected = Object.keys(data).filter((key) => !allowed.includes(key) && !(entry.op === 'PUT' && data[key] === null));
  if (unexpected.length > 0) throw new Malformed(`Unexpected change to ${unexpected.join(', ')} on ${entry.table}.`);
  return data;
}

/** The single row an operation inserts, limited to the columns it may set. */
function onlyInsert(entries: CrudEntry[], table: string, allowed: string[]): { id: string; data: Record<string, unknown> } {
  if (entries.length !== 1) throw new Malformed(`Expected a single insert into ${table}.`);
  const entry = single(entries, 'PUT', table);
  return { id: entry.id, data: onlyColumns(entry, allowed) };
}

/** The single row an operation updates, limited to the columns it may change, at least one of them changed. */
function onlyUpdate(entries: CrudEntry[], table: string, allowed: string[]): { id: string; data: Record<string, unknown> } {
  if (entries.length !== 1) throw new Malformed(`Expected a single update to ${table}.`);
  const entry = single(entries, 'PATCH', table);
  const data = onlyColumns(entry, allowed);
  if (!allowed.some((column) => column in data)) throw new Malformed(`Expected a change to ${allowed.join(' or ')}.`);
  return { id: entry.id, data };
}

/** A column's new value, or undefined when the update leaves it alone. */
const changed = (data: Record<string, unknown>, column: string) => (column in data ? data[column] : undefined);

/** The rows an operation changed besides the item it is about, which comes first: what the user saw go along with it. */
const alongside = (entries: CrudEntry[], table: string) => entries.slice(1).flatMap((entry) => (entry.op === 'PATCH' && entry.table === table ? [entry.id] : []));

const translators: Record<string, (entries: CrudEntry[], beneath: string[] | undefined) => unknown> = {
  [OperationName.captureText](entries) {
    if (entries.length !== 2) throw new Malformed('A capture writes exactly one task and one capture.');
    const task = single(entries, 'PUT', 'tasks');
    const capture = single(entries, 'PUT', 'captures');
    onlyColumns(task, ['title', 'created_at']);
    const data = onlyColumns(capture, ['task_id', 'text', 'captured_at']);
    if (data.task_id !== task.id) throw new Malformed('The capture does not belong to the task it created.');
    return { taskId: task.id, captureId: capture.id, text: data.text, capturedAt: data.captured_at };
  },

  [OperationName.captureVoice](entries) {
    if (entries.length !== 2) throw new Malformed('A capture writes exactly one task and one capture.');
    const task = single(entries, 'PUT', 'tasks');
    const capture = single(entries, 'PUT', 'captures');
    const taskData = onlyColumns(task, ['title', 'created_at']);
    const data = onlyColumns(capture, ['task_id', 'recording_type', 'captured_at']);
    if (data.task_id !== task.id) throw new Malformed('The capture does not belong to the task it created.');
    return { taskId: task.id, captureId: capture.id, title: taskData.title, recordingType: data.recording_type, capturedAt: data.captured_at };
  },

  [OperationName.receiveRecording]() {
    throw new Malformed('A recording is received through the recordings endpoint, once its audio has arrived.');
  },

  [OperationName.transcribeRecording]() {
    throw new Malformed('Only the server transcribes recordings.');
  },

  [OperationName.failTranscription]() {
    throw new Malformed('Only the server transcribes recordings.');
  },

  [OperationName.importOmniFocus]() {
    throw new Malformed('Only the import command imports from OmniFocus.');
  },

  [OperationName.renameTask](entries) {
    if (entries.length !== 1) throw new Malformed('A rename changes exactly one task.');
    const task = single(entries, 'PATCH', 'tasks');
    const data = onlyColumns(task, ['title']);
    if (!('title' in data)) throw new Malformed('A rename must change the title.');
    return { taskId: task.id, title: data.title };
  },

  [OperationName.createTask](entries) {
    // The task's row, then a link row for each tag it starts with.
    const task = single(entries, 'PUT', 'tasks');
    const data = onlyColumns(task, ['title', 'project_id', 'parent_id', 'position', 'created_at']);
    const links = entries.filter((entry) => entry !== task);
    const tags = links.map((link) => {
      if (link.op !== 'PUT' || link.table !== 'task_tags') throw new Malformed('A new task writes only its own row and its tags.');
      const tag = onlyColumns(link, ['task_id', 'tag_id']);
      if (tag.task_id !== task.id) throw new Malformed('A tag does not belong to the task it was added with.');
      return { taskTagId: link.id, tagId: tag.tag_id };
    });
    return {
      taskId: task.id,
      projectId: data.project_id ?? null,
      parentId: data.parent_id ?? null,
      title: data.title,
      position: data.position ?? null,
      createdAt: data.created_at,
      tags,
    };
  },

  [OperationName.editTaskNote](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['note']);
    return { taskId: id, note: data.note ?? '' };
  },

  [OperationName.completeTask](entries) {
    // The completed task comes first; then the client's own copy of completing the tasks beneath it and of the
    // next occurrence of a repeating task, which the server works out for itself.
    const [completion, ...rest] = entries;
    const { id, data } = onlyUpdate(completion ? [completion] : [], 'tasks', ['completed_at']);
    if (typeof data.completed_at !== 'string') throw new Malformed('A completion must set when the task was completed.');
    for (const entry of rest) {
      if (entry.op === 'PUT' && (entry.table === 'tasks' || entry.table === 'task_tags')) continue;
      if (entry.op !== 'PATCH' || entry.table !== 'tasks' || typeof onlyColumns(entry, ['completed_at']).completed_at !== 'string') {
        throw new Malformed('A completion only completes the tasks beneath it and adds the next occurrence.');
      }
    }
    return { taskId: id, completedAt: data.completed_at, beneath: alongside(entries, 'tasks') };
  },

  [OperationName.dropTask](entries, beneath) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['dropped_at']);
    if (typeof data.dropped_at !== 'string') throw new Malformed('A drop must set when the task was dropped.');
    return { taskId: id, droppedAt: data.dropped_at, beneath };
  },

  [OperationName.skipTask](entries, beneath) {
    // The dropped occurrence comes first; then the client's own copy of the next one, which the server works out.
    const [drop, ...successor] = entries;
    const { id, data } = onlyUpdate(drop ? [drop] : [], 'tasks', ['dropped_at']);
    if (typeof data.dropped_at !== 'string') throw new Malformed('A skip must set when the occurrence was dropped.');
    if (successor.some((entry) => entry.op !== 'PUT' || (entry.table !== 'tasks' && entry.table !== 'task_tags'))) {
      throw new Malformed('A skip only adds the next occurrence and its tags.');
    }
    return { taskId: id, droppedAt: data.dropped_at, beneath };
  },

  [OperationName.deleteTask](entries) {
    // The deleted task comes first; then the client's own copy of deleting what is beneath it.
    const [deletion] = entries;
    const { id, data } = onlyUpdate(deletion ? [deletion] : [], 'tasks', ['deleted_at']);
    if (typeof data.deleted_at !== 'string') throw new Malformed('A deletion must set when the task was deleted.');
    for (const entry of entries) {
      if (entry.op !== 'PATCH' || entry.table !== 'tasks' || typeof onlyColumns(entry, ['deleted_at']).deleted_at !== 'string') {
        throw new Malformed('Deleting a task only deletes it and the tasks beneath it.');
      }
    }
    return { taskId: id, deletedAt: data.deleted_at, beneath: alongside(entries, 'tasks') };
  },

  [OperationName.reopenTask](entries) {
    // The nearest task with something to clear comes first; then the client's own copy of reopening the tasks above
    // it, and of taking away untouched next occurrences, which the server works out for itself.
    const [reopen] = entries;
    const { id } = onlyUpdate(reopen ? [reopen] : [], 'tasks', ['completed_at', 'dropped_at']);
    for (const entry of entries) {
      if (entry.op === 'DELETE' && (entry.table === 'tasks' || entry.table === 'task_tags')) continue;
      const cleared = entry.op === 'PATCH' && entry.table === 'tasks' ? Object.values(onlyColumns(entry, ['completed_at', 'dropped_at'])) : [];
      if (cleared.length === 0 || cleared.some((value) => value !== null)) {
        throw new Malformed('Reopening a task must only clear when tasks were completed or dropped, and remove next occurrences.');
      }
    }
    return { taskId: id, reopened: [id, ...alongside(entries, 'tasks')] };
  },

  [OperationName.deferTask](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['defer_until']);
    return { taskId: id, deferUntil: data.defer_until ?? null };
  },

  [OperationName.setTaskDue](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['due_at']);
    return { taskId: id, dueAt: data.due_at ?? null };
  },

  // Clients store the flag as SQLite does a boolean, 1 or 0.
  [OperationName.flagTask](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['flagged']);
    if (data.flagged !== 1 && data.flagged !== true) throw new Malformed('Flagging a task must set its flag.');
    return { taskId: id };
  },

  [OperationName.unflagTask](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['flagged']);
    if (data.flagged !== 0 && data.flagged !== false) throw new Malformed('Unflagging a task must clear its flag.');
    return { taskId: id };
  },

  [OperationName.setTaskRepeat](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['repeat_mode', 'repeat_time_zone', 'repeat_day']);
    return { taskId: id, mode: changed(data, 'repeat_mode'), timeZone: changed(data, 'repeat_time_zone') };
  },

  [OperationName.reorderTask](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['position']);
    return { taskId: id, position: data.position };
  },

  [OperationName.moveTask](entries) {
    // The moved task comes first; then the client's own copy of its children following it, which the
    // server works out for itself.
    const [move, ...children] = entries;
    const { id, data } = onlyUpdate(move ? [move] : [], 'tasks', ['project_id', 'parent_id', 'position']);
    // Clients send only the columns that changed, so the position is absent when it stays the same.
    if (!('project_id' in data)) throw new Malformed('A move must change the project.');
    if ((data.parent_id ?? null) !== null) throw new Malformed('A moved task leaves its parent.');
    for (const child of children) {
      if (child.op !== 'PATCH' || child.table !== 'tasks' || onlyColumns(child, ['project_id']).project_id !== data.project_id) {
        throw new Malformed('A move changes only the project of the moved task’s children.');
      }
    }
    return { taskId: id, projectId: data.project_id ?? null, position: changed(data, 'position') };
  },

  [OperationName.nestTask](entries) {
    const { id, data } = onlyUpdate(entries, 'tasks', ['parent_id', 'position']);
    return { taskId: id, parentId: changed(data, 'parent_id'), position: changed(data, 'position') };
  },

  [OperationName.createFolder](entries) {
    const { id, data } = onlyInsert(entries, 'folders', ['name', 'parent_id', 'position']);
    return { folderId: id, name: data.name, parentId: data.parent_id ?? null, position: data.position };
  },

  [OperationName.renameFolder](entries) {
    const { id, data } = onlyUpdate(entries, 'folders', ['name']);
    return { folderId: id, name: data.name };
  },

  [OperationName.moveFolder](entries) {
    const { id, data } = onlyUpdate(entries, 'folders', ['parent_id', 'position']);
    return { folderId: id, parentId: changed(data, 'parent_id'), position: changed(data, 'position') };
  },

  [OperationName.deleteFolder](entries) {
    // The folder comes first; then the client's own copy of clearing its designations, which the server works out.
    const [deletion, ...settings] = entries;
    const { id, data } = onlyUpdate(deletion ? [deletion] : [], 'folders', ['deleted_at']);
    if (typeof data.deleted_at !== 'string') throw new Malformed('A deletion must set when the folder was deleted.');
    for (const entry of settings) {
      if (entry.op !== 'PATCH' || entry.table !== 'settings' || Object.values(onlyColumns(entry, Object.values(scopeFolderColumn))).some((v) => v !== null)) {
        throw new Malformed('Deleting a folder only deletes it and its designations.');
      }
    }
    return { folderId: id, deletedAt: data.deleted_at };
  },

  [OperationName.createProject](entries) {
    const { id, data } = onlyInsert(entries, 'projects', ['name', 'kind', 'folder_id', 'position']);
    return { projectId: id, name: data.name, kind: data.kind, folderId: data.folder_id ?? null, position: data.position };
  },

  [OperationName.renameProject](entries) {
    const { id, data } = onlyUpdate(entries, 'projects', ['name']);
    return { projectId: id, name: data.name };
  },

  [OperationName.moveProject](entries) {
    const { id, data } = onlyUpdate(entries, 'projects', ['folder_id', 'position']);
    return { projectId: id, folderId: changed(data, 'folder_id'), position: changed(data, 'position') };
  },

  [OperationName.deferProject](entries) {
    const { id, data } = onlyUpdate(entries, 'projects', ['defer_until']);
    return { projectId: id, deferUntil: data.defer_until ?? null };
  },

  [OperationName.setProjectDue](entries) {
    const { id, data } = onlyUpdate(entries, 'projects', ['due_at']);
    return { projectId: id, dueAt: data.due_at ?? null };
  },

  [OperationName.pauseProject](entries) {
    const { id, data } = onlyUpdate(entries, 'projects', ['status']);
    if (data.status !== ProjectStatus.paused) throw new Malformed('Pausing a project must set it to paused.');
    return { projectId: id };
  },

  [OperationName.resumeProject](entries) {
    const { id, data } = onlyUpdate(entries, 'projects', ['status']);
    if (data.status !== ProjectStatus.active) throw new Malformed('Resuming a project must set it to active.');
    return { projectId: id };
  },

  [OperationName.completeProject](entries) {
    // The project comes first; then the client's own copy of completing the tasks in it.
    const [completion, ...tasks] = entries;
    const { id, data } = onlyUpdate(completion ? [completion] : [], 'projects', ['completed_at']);
    if (typeof data.completed_at !== 'string') throw new Malformed('A completion must set when the project was completed.');
    for (const entry of tasks) {
      if (entry.op !== 'PATCH' || entry.table !== 'tasks' || typeof onlyColumns(entry, ['completed_at']).completed_at !== 'string') {
        throw new Malformed('Completing a project only completes it and its tasks.');
      }
    }
    return { projectId: id, completedAt: data.completed_at, beneath: alongside(entries, 'tasks') };
  },

  [OperationName.dropProject](entries, beneath) {
    const { id, data } = onlyUpdate(entries, 'projects', ['dropped_at']);
    if (typeof data.dropped_at !== 'string') throw new Malformed('A drop must set when the project was dropped.');
    return { projectId: id, droppedAt: data.dropped_at, beneath };
  },

  [OperationName.reopenProject](entries) {
    const { id, data } = onlyUpdate(entries, 'projects', ['completed_at', 'dropped_at']);
    if (Object.values(data).some((value) => value !== null)) throw new Malformed('Reopening a project must clear when it was completed or dropped.');
    return { projectId: id };
  },

  [OperationName.deleteProject](entries) {
    // The project comes first; then the client's own copy of deleting its tasks.
    const [deletion, ...tasks] = entries;
    const { id, data } = onlyUpdate(deletion ? [deletion] : [], 'projects', ['deleted_at']);
    if (typeof data.deleted_at !== 'string') throw new Malformed('A deletion must set when the project was deleted.');
    for (const entry of tasks) {
      if (entry.op !== 'PATCH' || entry.table !== 'tasks' || typeof onlyColumns(entry, ['deleted_at']).deleted_at !== 'string') {
        throw new Malformed('Deleting a project only deletes it and its tasks.');
      }
    }
    return { projectId: id, deletedAt: data.deleted_at, beneath: alongside(entries, 'tasks') };
  },

  [OperationName.createTag](entries) {
    const { id, data } = onlyInsert(entries, 'tags', ['name', 'parent_id', 'position']);
    return { tagId: id, name: data.name, parentId: data.parent_id ?? null, position: data.position };
  },

  [OperationName.renameTag](entries) {
    const { id, data } = onlyUpdate(entries, 'tags', ['name']);
    return { tagId: id, name: data.name };
  },

  [OperationName.moveTag](entries) {
    const { id, data } = onlyUpdate(entries, 'tags', ['parent_id', 'position']);
    return { tagId: id, parentId: changed(data, 'parent_id'), position: changed(data, 'position') };
  },

  [OperationName.deleteTag](entries) {
    // The tag comes first; then the client's own copy of deleting the tags beneath it, removing their links and
    // clearing the People designation, which the server works out.
    const [deletion] = entries;
    const { id, data } = onlyUpdate(deletion ? [deletion] : [], 'tags', ['deleted_at']);
    if (typeof data.deleted_at !== 'string') throw new Malformed('A deletion must set when the tag was deleted.');
    for (const entry of entries) {
      if (entry.op === 'DELETE' && entry.table === 'task_tags') continue;
      if (entry.op === 'PATCH' && entry.table === 'settings' && onlyColumns(entry, [peopleTagColumn])[peopleTagColumn] === null) continue;
      if (entry.op !== 'PATCH' || entry.table !== 'tags' || typeof onlyColumns(entry, ['deleted_at']).deleted_at !== 'string') {
        throw new Malformed('Deleting a tag only deletes it and the tags beneath it, and takes them off tasks.');
      }
    }
    // The previous values a removed link comes with say which tag was on which task; without them, any may have been.
    const removed = entries.filter((entry) => entry.op === 'DELETE');
    const links = removed.every(({ old }) => isUuid(old?.task_id) && isUuid(old.tag_id)) ? removed.map(({ old }) => ({ taskId: old!.task_id, tagId: old!.tag_id })) : undefined;
    return { tagId: id, deletedAt: data.deleted_at, beneath: alongside(entries, 'tags'), links };
  },

  [OperationName.tagTask](entries) {
    const { id, data } = onlyInsert(entries, 'task_tags', ['task_id', 'tag_id']);
    return { taskTagId: id, taskId: data.task_id, tagId: data.tag_id };
  },

  [OperationName.untagTask](entries) {
    // A delete carries no data, but the client sends the link's previous values, which say which tag left which task.
    const pairs = new Set(
      entries.map((entry) => {
        if (entry.op !== 'DELETE' || entry.table !== 'task_tags') throw new Malformed('Removing a tag only deletes links.');
        const { task_id: taskId, tag_id: tagId } = entry.old ?? {};
        if (typeof taskId !== 'string' || typeof tagId !== 'string') throw new Malformed('A removed link must say which task and tag it joined.');
        return JSON.stringify({ taskId, tagId });
      }),
    );
    if (pairs.size !== 1) throw new Malformed('Removing a tag takes one tag off one task.');
    return JSON.parse([...pairs][0]!);
  },

  [OperationName.designateFolder](entries) {
    const { id, data } = onlyUpdate(entries, 'settings', Object.values(scopeFolderColumn));
    if (id !== settingsId) throw new Malformed('Settings are kept in a single row.');
    const scopes = Object.values(FolderScope).filter((scope) => scopeFolderColumn[scope] in data);
    if (scopes.length !== 1) throw new Malformed('A designation chooses the folder for one scope.');
    const [scope] = scopes;
    return { scope, folderId: data[scopeFolderColumn[scope!]] ?? null };
  },

  [OperationName.designatePeopleTag](entries) {
    const { id, data } = onlyUpdate(entries, 'settings', [peopleTagColumn]);
    if (id !== settingsId) throw new Malformed('Settings are kept in a single row.');
    return { tagId: data[peopleTagColumn] ?? null };
  },

  [OperationName.undoDeletion](entries) {
    // What the user undid the deletion of comes first; then the client's own copy of bringing back what went with it.
    const [item] = entries;
    const entity = items.find((name) => tables[name as keyof typeof tables] === item?.table);
    for (const entry of entries) {
      if (entry.op !== 'PATCH' || onlyColumns(entry, ['deleted_at']).deleted_at !== null) throw new Malformed('Undoing a deletion must only clear when things were deleted.');
    }
    return { entity, id: item?.id };
  },

  [OperationName.resolveConflict](entries) {
    const { id, data } = onlyUpdate(entries, 'conflicts', ['resolved_at']);
    if (typeof data.resolved_at !== 'string') throw new Malformed('Resolving a conflict must set when it was resolved.');
    return { conflictId: id, resolvedAt: data.resolved_at };
  },
};
