import { describeDate, describeMoment, type DateKind } from './dates.ts';
import { OperationName } from './operations.ts';
import { ProjectKind, ProjectStatus } from './organisation.ts';
import { RepeatMode } from './recurrence.ts';

// An item's history as the server's queries give it, and how it is put into words.

export interface Actor {
  type: 'user';
  id: string;
}

export interface ChangeView {
  entity: string;
  entityId: string;
  kind: 'create' | 'update' | 'delete';
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** One operation, with what it changed about the item the history is of. */
export interface HistoryEntry {
  opId: string;
  operation: string;
  actor: Actor;
  source: string | null;
  /** When it was performed, or when the server received it if the client did not say. */
  performedAt: string;
  /** When the server received and applied it. */
  recordedAt: string;
  changes: ChangeView[];
  /** What the projects, folders, tags and tasks its changes refer to are called now, by id. */
  names: Record<string, string>;
}

export interface HistoryDetail {
  label: string;
  /** Left out where there was nothing before, as when the item was created or was given a tag. */
  before?: string;
  after: string;
}

const summaries: Record<OperationName, string> = {
  [OperationName.captureText]: 'Captured',
  [OperationName.captureVoice]: 'Captured by voice',
  [OperationName.receiveRecording]: 'Recording uploaded',
  [OperationName.transcribeRecording]: 'Recording transcribed',
  [OperationName.failTranscription]: 'Transcription failed',
  [OperationName.renameTask]: 'Renamed',
  [OperationName.createTask]: 'Created',
  [OperationName.editTaskNote]: 'Note edited',
  [OperationName.completeTask]: 'Completed',
  [OperationName.reopenTask]: 'Reopened',
  [OperationName.dropTask]: 'Dropped',
  [OperationName.skipTask]: 'Occurrence skipped',
  [OperationName.deleteTask]: 'Deleted',
  [OperationName.deferTask]: 'Defer date changed',
  [OperationName.setTaskDue]: 'Due date changed',
  [OperationName.flagTask]: 'Flagged',
  [OperationName.unflagTask]: 'Flag removed',
  [OperationName.setTaskRepeat]: 'Repeat changed',
  [OperationName.reorderTask]: 'Reordered',
  [OperationName.moveTask]: 'Moved',
  [OperationName.nestTask]: 'Moved',
  [OperationName.createFolder]: 'Created',
  [OperationName.renameFolder]: 'Renamed',
  [OperationName.moveFolder]: 'Moved',
  [OperationName.deleteFolder]: 'Deleted',
  [OperationName.createProject]: 'Created',
  [OperationName.renameProject]: 'Renamed',
  [OperationName.moveProject]: 'Moved',
  [OperationName.deferProject]: 'Defer date changed',
  [OperationName.setProjectDue]: 'Due date changed',
  [OperationName.pauseProject]: 'Paused',
  [OperationName.resumeProject]: 'Resumed',
  [OperationName.completeProject]: 'Completed',
  [OperationName.dropProject]: 'Dropped',
  [OperationName.reopenProject]: 'Reopened',
  [OperationName.deleteProject]: 'Deleted',
  [OperationName.createTag]: 'Created',
  [OperationName.renameTag]: 'Renamed',
  [OperationName.moveTag]: 'Moved',
  [OperationName.deleteTag]: 'Deleted',
  [OperationName.tagTask]: 'Tag added',
  [OperationName.untagTask]: 'Tag removed',
  [OperationName.designateFolder]: 'Folder chosen for Actionable',
  [OperationName.designatePeopleTag]: 'People tag chosen',
  [OperationName.resolveConflict]: 'Conflict dealt with',
  [OperationName.undoDeletion]: 'Deletion undone',
  [OperationName.importOmniFocus]: 'Imported',
};

/** What an operation does, in the past tense and without what it was done to. */
export const summariseOperation = (operation: string): string => summaries[operation as OperationName] ?? sentence(operation);

/** What an operation did, from the point of view of the item whose history it is in. */
export function summariseEntry(itemId: string, { operation, changes }: HistoryEntry): string {
  const own = changes.find((change) => change.entityId === itemId);
  if (own?.kind === 'create' && (operation === OperationName.completeTask || operation === OperationName.skipTask)) return 'Created as the next occurrence';
  // Completing that one again brings this one back under the same id, with this in its history.
  if (own?.kind === 'delete' && operation === OperationName.reopenTask) return 'Removed, as the one before it was reopened';
  if (own?.kind === 'update' && !['completed_at', 'dropped_at', 'deleted_at'].some((column) => column in (own.after ?? {}))) {
    if (operation in ending) return `Moved out, as what it was in was ${ending[operation]}`;
    if (operation === OperationName.reopenTask || operation === OperationName.reopenProject) return 'Put back, as what it was in was reopened';
  }
  if (!own && operation === OperationName.deleteTag) return 'Tag deleted';
  return summariseOperation(operation);
}

const ending: Record<string, string> = {
  [OperationName.completeTask]: 'completed',
  [OperationName.completeProject]: 'completed',
  [OperationName.dropTask]: 'dropped',
  [OperationName.skipTask]: 'dropped',
  [OperationName.dropProject]: 'dropped',
  [OperationName.deleteTask]: 'deleted',
  [OperationName.deleteProject]: 'deleted',
  [OperationName.deleteTag]: 'deleted',
};

const clients: Record<string, string> = { web: 'You, on the desktop', android: 'You, on the phone', transcription: 'Automatic transcription', omnifocus: 'From OmniFocus' };

/** Who performed an operation, and through what. */
export function describeActor({ source }: Pick<HistoryEntry, 'source'>): string {
  return source === null ? 'You' : (clients[source] ?? `You, through ${source}`);
}

type Names = Record<string, string>;

interface Column {
  label: string;
  show(value: unknown, names: Names, now: Date): string;
}

const text = (label: string): Column => ({ label, show: (value) => (value === null || value === '' ? 'none' : String(value)) });
const named = (label: string): Column => ({ label, show: (value, names) => (value === null ? 'none' : (names[String(value)] ?? 'something since removed')) });
const date = (label: string, kind: DateKind): Column => ({ label, show: (value, _names, now) => (value === null ? 'none' : describeDate(String(value), kind, now)) });
const moment = (label: string): Column => ({ label, show: (value, _names, now) => (value === null ? 'no' : describeMoment(String(value), now)) });
const choice = (label: string, options: Record<string, string>, none = 'none'): Column => ({
  label,
  show: (value) => (value === null ? none : (options[String(value)] ?? String(value))),
});

const repeats: Record<RepeatMode, string> = { [RepeatMode.fixed]: 'monthly on schedule', [RepeatMode.afterCompletion]: 'monthly after completion' };
const kinds: Record<ProjectKind, string> = { [ProjectKind.project]: 'project', [ProjectKind.singleActions]: 'single-action list' };
const statuses: Partial<Record<ProjectStatus, string>> = { [ProjectStatus.active]: 'active', [ProjectStatus.paused]: 'paused' };

const lifecycle = { completed_at: moment('Completed'), dropped_at: moment('Dropped'), deleted_at: moment('Deleted') };
const dates = { defer_until: date('Defer until', 'defer'), due_at: date('Due', 'due') };

// In the order they are shown, since the database does not keep one.
const columns: Record<string, Record<string, Column>> = {
  task: {
    title: text('Title'),
    note: text('Note'),
    project_id: named('Project'),
    parent_id: named('Beneath'),
    ...dates,
    flagged: { label: 'Flagged', show: (value) => (value ? 'yes' : 'no') },
    repeat_mode: choice('Repeats', repeats, 'no'),
    repeat_time_zone: text('Repeats in time zone'),
    repeat_day: text('Repeats on day of the month'),
    ...lifecycle,
  },
  transcription: { text: text('Transcript'), failure: text('Reason') },
  folder: { name: text('Name'), parent_id: named('Folder'), ...lifecycle },
  project: { name: text('Name'), kind: choice('Kind', kinds), status: choice('Status', statuses), folder_id: named('Folder'), ...dates, ...lifecycle },
  tag: { name: text('Name'), parent_id: named('Beneath'), ...lifecycle },
  setting: { personal_folder_id: named('Actionable — Personal'), work_folder_id: named('Actionable — Work'), people_tag_id: named('People tag') },
};

// Shown elsewhere (the original capture and its recording), said by the entry itself, or of no meaning to a reader.
const unshownEntities = ['capture', 'recording'];
const unshownColumns = ['position', 'created_at', 'transcribed_at', 'failed_at'];

const sentence = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replaceAll('_', ' ');

/** The before and after values of an entry's changes, in words. A column nothing here knows of is shown as it is stored. */
export function describeChanges({ changes, names }: Pick<HistoryEntry, 'changes' | 'names'>, now: Date): HistoryDetail[] {
  // A removed task held only what the entry that created it says, as one with changes of its own is kept.
  if (changes.some(({ entity, kind }) => entity === 'task' && kind === 'delete')) return [];
  return changes.flatMap(({ entity, kind, before, after }): HistoryDetail[] => {
    if (unshownEntities.includes(entity)) return [];
    const row = after ?? before ?? {};
    if (entity === 'task_tag') {
      const tag = named('Tag').show(row.tag_id, names, now);
      return [kind === 'delete' ? { label: 'Tag', before: tag, after: 'removed' } : { label: 'Tag', after: tag }];
    }
    const known = Object.keys(columns[entity] ?? {});
    const present = [...known.filter((name) => name in row), ...Object.keys(row).filter((name) => !known.includes(name) && !unshownColumns.includes(name))];
    return present.flatMap((name): HistoryDetail[] => {
      const { label, show } = columns[entity]?.[name] ?? text(sentence(name));
      if (kind === 'update') return [{ label, before: show(before?.[name] ?? null, names, now), after: show(row[name], names, now) }];
      return row[name] === null || row[name] === '' ? [] : [{ label, after: show(row[name], names, now) }];
    });
  });
}
