import { describeMoment } from './dates.ts';
import { describeChanges, summariseOperation, type ChangeView, type HistoryDetail } from './history.ts';
import { OperationName } from './operations.ts';

// Edits that met something done on another device and could not simply both stand. The server raises a conflict for
// each, and it is listed on the desktop until the user has dealt with it.

export const ConflictKind = {
  /** Two devices changed the same thing. The change that reached the server last stands. */
  overwritten: 'overwritten',
  /** The server could not apply a change, because of something done elsewhere first. */
  refused: 'refused',
} as const;

export type ConflictKind = (typeof ConflictKind)[keyof typeof ConflictKind];

/** One side of a conflict: what was done, where and when. */
export interface ConflictEdit {
  operation: string;
  source: string | null;
  performedAt: string;
}

export interface ConflictDetails {
  /** The edit the conflict is about. */
  edit: ConflictEdit;
  /** What it met from another device. */
  other: ConflictEdit | null;
  /** What became of the item's values: from what was replaced to what stands, or from what stands to what was refused. */
  changes: ChangeView[];
  /** Why a change was refused. */
  reason?: string;
}

export interface Conflict {
  id: string;
  kind: string;
  /** The item it is about. */
  entity: string;
  entityId: string;
  details: ConflictDetails;
  raisedAt: string;
}

/**
 * The operations by which the user changes each column. A value set any other way, such as a transcript becoming a
 * title, is not an edit that can be lost. Columns not here, such as an item's place among its siblings, are not worth
 * asking the user about.
 */
export const editsOf: Record<string, readonly string[]> = {
  title: [OperationName.renameTask],
  name: [OperationName.renameProject, OperationName.renameFolder, OperationName.renameTag],
  note: [OperationName.editTaskNote],
  project_id: [OperationName.moveTask],
  parent_id: [OperationName.moveTask, OperationName.nestTask, OperationName.moveFolder, OperationName.moveTag],
  folder_id: [OperationName.moveProject],
  defer_until: [OperationName.deferTask, OperationName.deferProject],
  due_at: [OperationName.setTaskDue, OperationName.setProjectDue],
  flagged: [OperationName.flagTask, OperationName.unflagTask],
  repeat_mode: [OperationName.setTaskRepeat],
  repeat_time_zone: [OperationName.setTaskRepeat],
  status: [OperationName.pauseProject, OperationName.resumeProject],
  personal_folder_id: [OperationName.designateFolder],
  work_folder_id: [OperationName.designateFolder],
  people_tag_id: [OperationName.designatePeopleTag],
};

const devices: Record<string, string> = { web: 'on the desktop', android: 'on the phone' };

const where = (edit: ConflictEdit | null) => (edit?.source ? (devices[edit.source] ?? `through ${edit.source}`) : 'elsewhere');

/** Where and when an edit was made, such as "on the phone (Mon 21 Dec 10:00)". */
const whereAndWhen = (edit: ConflictEdit | null, now: Date) => (edit ? `${where(edit)} (${describeMoment(edit.performedAt, now)})` : 'elsewhere');

/** The ids of the items a conflict refers to, whose names `describeConflict` needs. */
export function itemsIn({ entityId, details }: Conflict): string[] {
  const values = details.changes.flatMap(({ before, after }) => [...Object.entries(before ?? {}), ...Object.entries(after ?? {})]);
  return [...new Set([entityId, ...values.flatMap(([column, value]) => (column.endsWith('_id') && typeof value === 'string' ? [value] : []))])];
}

/** A conflict in words, given what the items it refers to are called now, by id. */
export function describeConflict(conflict: Conflict, names: Record<string, string>, now: Date): { name: string; message: string; details: HistoryDetail[] } {
  const { entity, entityId, details } = conflict;
  return {
    name: entity === 'setting' ? 'Settings' : (names[entityId] ?? nameGiven(conflict) ?? 'Something since removed'),
    message: messageOf(conflict, now),
    details: describeChanges({ changes: details.changes, names }, now),
  };
}

/** What an item that could not be created would have been called. */
function nameGiven({ entityId, details }: Conflict): string | null {
  const given = details.changes.find((change) => change.entityId === entityId)?.after;
  const name = given?.title ?? given?.name;
  return typeof name === 'string' ? name : null;
}

function messageOf({ kind, details }: Conflict, now: Date): string {
  const { edit, other, reason } = details;
  switch (kind) {
    case ConflictKind.overwritten:
      return `Changed in two places. The change made ${whereAndWhen(edit, now)} replaced the one made ${whereAndWhen(other, now)}.`;
    case ConflictKind.refused:
      return `${summariseOperation(edit.operation)} ${whereAndWhen(edit, now)}, but that could not be done. ${reason ?? ''}`.trim();
    default:
      return `Something done ${whereAndWhen(edit, now)} needs checking.`;
  }
}
