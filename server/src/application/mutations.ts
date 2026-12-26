import { ConflictKind, editsOf, OperationName, type ChangeView, type ConflictDetails, type ConflictEdit } from '@salamifocus/domain';
import type { TransactionSql } from '../db.ts';
import { Rejection } from './rejection.ts';

/** The table each entity's rows are in. */
export const tables = {
  task: 'tasks',
  capture: 'captures',
  recording: 'recordings',
  transcription: 'transcriptions',
  folder: 'folders',
  project: 'projects',
  tag: 'tags',
  task_tag: 'task_tags',
  setting: 'settings',
  conflict: 'conflicts',
} as const;

export type Entity = keyof typeof tables;

export type Row = Record<string, string | number | boolean | null>;

interface PendingChange {
  entity: Entity;
  entityId: string;
  kind: 'create' | 'update' | 'delete';
  before: Row | null;
  after: Row | null;
}

/** The operation being applied, as far as it matters to what it may overwrite. */
export interface Performed {
  /** What is being done, where and when. */
  edit: ConflictEdit;
  sessionId: string | null;
  /** See `OperationRequest`. */
  seen: Readonly<Record<string, Row>>;
  /** Whether a device has already shown it to the user as done, rather than waiting for the answer. */
  shown: boolean;
}

/** A change to some of an item's columns. */
function updated(entity: Entity, entityId: string, columns: readonly string[], before: Row, after: Row): ChangeView {
  const only = (row: Row) => Object.fromEntries(columns.map((column) => [column, row[column] ?? null]));
  return { entity, entityId, kind: 'update', before: only(before), after: only(after) };
}

/** Successive changes with those to the same item made one, from what it first held to what it last did. */
function merged(changes: ChangeView[]): ChangeView[] {
  const byItem = new Map<string, ChangeView>();
  for (const change of changes) {
    const earlier = byItem.get(change.entityId);
    const together = earlier?.kind === 'update' && change.kind === 'update';
    byItem.set(change.entityId, together ? { ...change, before: { ...change.before, ...earlier.before }, after: { ...earlier.after, ...change.after } } : change);
  }
  return [...byItem.values()];
}

/**
 * The only way operations change state. Each create, update or delete is written
 * and its before and after values are collected, so no mutation can happen
 * without a change record.
 */
export class Mutations {
  readonly now: string;
  readonly performed: Performed;
  readonly #tx: TransactionSql;
  readonly #changes: PendingChange[] = [];

  constructor(tx: TransactionSql, now: string, performed: Performed) {
    this.#tx = tx;
    this.now = now;
    this.performed = performed;
  }

  get changes(): readonly PendingChange[] {
    return this.#changes;
  }

  async exists(entity: Entity, id: string): Promise<boolean> {
    const rows = await this.#tx`SELECT 1 FROM ${this.#tx(tables[entity])} WHERE id = ${id}`;
    return rows.length > 0;
  }

  /** Every row of an entity, or those with one column equal to a value. Meant for small sets such as folders. */
  async list(entity: Entity, where?: { column: string; value: string | null }): Promise<Row[]> {
    if (!where) return this.#tx<Row[]>`SELECT * FROM ${this.#tx(tables[entity])}`;
    return this.#tx<Row[]>`SELECT * FROM ${this.#tx(tables[entity])} WHERE ${this.#tx(where.column)} IS NOT DISTINCT FROM ${where.value}`;
  }

  /** The current row, locked until the operation finishes so concurrent operations see each other's effects. */
  async read(entity: Entity, id: string): Promise<Row | null> {
    const [row] = await this.#tx<Row[]>`SELECT * FROM ${this.#tx(tables[entity])} WHERE id = ${id} FOR UPDATE`;
    return row ?? null;
  }

  /** The id of the link putting a tag on a task, or null if the task does not have it. */
  async taskTagId(taskId: string, tagId: string): Promise<string | null> {
    const [row] = await this.#tx<{ id: string }[]>`SELECT id FROM task_tags WHERE task_id = ${taskId} AND tag_id = ${tagId}`;
    return row?.id ?? null;
  }

  /** Whether an applied operation has ever changed this column of the row since it was created. */
  async changed(entity: Entity, id: string, column: string): Promise<boolean> {
    const rows = await this.#tx`
      SELECT 1 FROM changes WHERE entity = ${entity} AND entity_id = ${id} AND kind = 'update' AND after ? ${column} LIMIT 1`;
    return rows.length > 0;
  }

  /** Serialises operations that must see each other's effects, such as moves that could form a cycle. */
  async lock(name: string): Promise<void> {
    await this.#tx`SELECT pg_advisory_xact_lock(hashtextextended(${`lock:${name}`}, 0))`;
  }

  async create(entity: Entity, id: string, values: Row): Promise<void> {
    const row = { id, ...values };
    await this.#tx`INSERT INTO ${this.#tx(tables[entity])} ${this.#tx(row)}`;
    this.#changes.push({ entity, entityId: id, kind: 'create', before: null, after: values });
  }

  /**
   * Changes what the user asked to change, as opposed to what follows from it, which is `update`. Overwriting an edit
   * the device had not seen raises a conflict, so that edit can be put back.
   */
  async edit(entity: Entity, id: string, patch: Row): Promise<void> {
    const current = await this.read(entity, id);
    if (!current) throw new Rejection('not_found', `That ${entity} no longer exists.`);
    await this.update(entity, id, patch);

    if (this.#deletedUnseen(current)) {
      const changed = Object.keys(patch).filter((column) => column in editsOf && current[column] !== patch[column]);
      await this.raiseDeleted(entity, id, { edit: this.performed.edit, changes: changed.length === 0 ? [] : [updated(entity, id, changed, current, patch)] });
    }
    const unseen = await this.#unseenEdits(entity, current, Object.keys(patch));
    // Finishing or reopening something is an edit of it only once it is deleted, which is listed already.
    const overwritten = Object.keys(unseen.values).filter((column) => !['completed_at', 'dropped_at'].includes(column) && current[column] !== (patch[column] ?? null));
    if (overwritten.length === 0) return;
    await this.raise(ConflictKind.overwritten, entity, id, {
      edit: this.performed.edit,
      other: unseen.latest,
      changes: [updated(entity, id, overwritten, current, patch)],
    });
  }

  /** Whether the operation is a device's change to something that, unknown to it, has been deleted. */
  #deletedUnseen(current: Row): boolean {
    return this.performed.shown && (current.deleted_at ?? null) !== null && !this.performed.seen[current.id as string]?.deleted_at;
  }

  /** Marks something deleted. Edits to it that the device had not seen are kept, and raise a conflict so that it can be brought back. */
  async markDeleted(entity: Entity, row: Row, deletedAt: string): Promise<void> {
    const id = row.id as string;
    await this.update(entity, id, { deleted_at: deletedAt });
    const { values, latest } = await this.#unseenEdits(entity, row, Object.keys(editsOf));
    if (!latest) return;
    const changes = [updated(entity, id, Object.keys(values), this.performed.seen[id]!, values)];
    await this.raiseDeleted(entity, id, { edit: latest, other: this.performed.edit, changes });
  }

  /** Tells the user of changes to something deleted, in one conflict however many there are. */
  async raiseDeleted(entity: Entity, id: string, { edit, other, changes }: { edit: ConflictEdit; other?: ConflictEdit; changes: ChangeView[] }): Promise<void> {
    if (changes.length === 0) return;
    const existing = await this.#deletedConflict(id);
    if (!existing) {
      return this.raise(ConflictKind.deleted, entity, id, { edit, other: other ?? (await this.lastEdit(entity, id, ['deleted_at'])), changes });
    }
    const details = existing.details as unknown as ConflictDetails;
    await this.update('conflict', existing.id as string, { details: { ...details, edit, changes: merged([...details.changes, ...changes]) } as never });
  }

  /** Forgets changes to something deleted that have been taken back since, dealing with the conflict once none are left. */
  async withdraw(id: string, takenBack: (change: ChangeView) => boolean): Promise<void> {
    const conflict = await this.#deletedConflict(id);
    if (!conflict) return;
    const details = conflict.details as unknown as ConflictDetails;
    const changes = details.changes.filter((change) => !takenBack(change));
    if (changes.length === details.changes.length) return;
    await this.update('conflict', conflict.id as string, changes.length === 0 ? { resolved_at: this.now } : { details: { ...details, changes } as never });
  }

  /** The conflict, not dealt with yet, about changes to something deleted. */
  async #deletedConflict(id: string): Promise<Row | undefined> {
    return (await this.list('conflict', { column: 'entity_id', value: id })).find((c) => c.kind === ConflictKind.deleted && c.resolved_at === null);
  }

  /** Records that an edit met something done on another device, for the user to deal with. */
  async raise(kind: ConflictKind, entity: Entity, entityId: string, details: ConflictDetails): Promise<void> {
    await this.create('conflict', crypto.randomUUID(), { kind, entity, entity_id: entityId, details: details as never, raised_at: this.now });
  }

  /** The operation that last set any of an item's columns. */
  async lastEdit(entity: Entity, id: string, columns: readonly string[]): Promise<ConflictEdit | null> {
    const [last] = await this.#tx<{ name: string; source: string | null; performed_at: string }[]>`
      SELECT o.name, o.source, COALESCE(o.performed_at, o.recorded_at) AS performed_at
      FROM changes ch JOIN operations o ON o.id = ch.operation_id
      WHERE ch.entity = ${entity} AND ch.entity_id = ${id} AND ch.after ?| ${this.#tx.array([...columns])} ORDER BY ch.id DESC LIMIT 1`;
    return last ? { operation: last.name, source: last.source, performedAt: last.performed_at } : null;
  }

  /** What the operation that last deleted an item changed, in order. */
  async deletionOf(entity: Entity, id: string): Promise<ChangeView[]> {
    return this.#tx<ChangeView[]>`
      SELECT entity, entity_id AS "entityId", kind, before, after FROM changes WHERE operation_id = (
        SELECT operation_id FROM changes
        WHERE entity = ${entity} AND entity_id = ${id} AND after ->> 'deleted_at' IS NOT NULL ORDER BY id DESC LIMIT 1
      ) ORDER BY id`;
  }

  /** Whether something, now finished, was finished after a task was last deleted, before the operation being applied. */
  async finishedSinceDeletion({ entity, id }: { entity: Entity; id: string }, taskId: string): Promise<boolean> {
    const [last] = await this.#tx<{ since: boolean }[]>`
      SELECT (SELECT max(id) FROM changes WHERE entity = ${entity} AND entity_id = ${id} AND after ?| ${this.#tx.array(['completed_at', 'dropped_at'])})
           > (SELECT max(id) FROM changes WHERE entity = 'task' AND entity_id = ${taskId} AND after ? 'deleted_at') AS since`;
    return last?.since ?? false;
  }

  /** Whether an item has moved again since the operation that raised a conflict about where that moved it to. */
  async movedSince(conflictId: string, { entity, id }: { entity: Entity; id: string }): Promise<boolean> {
    const [last] = await this.#tx<{ moved: boolean | null }[]>`
      SELECT (SELECT operation_id FROM changes WHERE entity = ${entity} AND entity_id = ${id} AND after ?| ${this.#tx.array(['project_id', 'parent_id', 'folder_id'])} ORDER BY id DESC LIMIT 1)
          <> (SELECT operation_id FROM changes WHERE entity = 'conflict' AND entity_id = ${conflictId} AND kind = 'create') AS moved`;
    return last?.moved ?? false;
  }

  /**
   * The operation that last completed, dropped or reopened a task after it was last deleted, before the one being
   * applied: only one on the task itself, which is what it changes first, and not on what the task is in.
   */
  async sinceDeletion(taskId: string): Promise<string | null> {
    const [latest] = await this.#tx<{ name: string; itself: boolean; deleted: boolean }[]>`
      SELECT o.name, ch.after ? 'deleted_at' AS deleted, (SELECT entity_id FROM changes WHERE operation_id = o.id ORDER BY id LIMIT 1) = ${taskId} AS itself
      FROM changes ch JOIN operations o ON o.id = ch.operation_id
      WHERE ch.entity = 'task' AND ch.entity_id = ${taskId} AND ch.after ?| ${this.#tx.array(['deleted_at', 'completed_at', 'dropped_at'])}
      ORDER BY ch.id DESC LIMIT 1`;
    return latest?.itself && !latest.deleted ? latest.name : null;
  }

  /** Which of a row's values, among some columns, were set by an edit the device had not seen, and the latest such edit. */
  async #unseenEdits(entity: Entity, current: Row, columns: readonly string[]): Promise<{ values: Row; latest: ConflictEdit | null }> {
    const seen = this.performed.seen[current.id as string] ?? {};
    const values: Row = {};
    let latest: ConflictEdit | null = null;
    for (const column of columns) {
      if (!(column in seen) || seen[column] === current[column]) continue;
      const edit = await this.#unseenEdit(entity, current.id as string, column, seen[column] ?? null);
      if (!edit) continue;
      values[column] = current[column] ?? null;
      if (!latest || edit.performedAt > latest.performedAt) latest = edit;
    }
    return { values, latest };
  }

  /** The edit that set a column's current value, if it was made on another device after that had the value `seen`. */
  async #unseenEdit(entity: Entity, id: string, column: string, seen: Row[string]): Promise<ConflictEdit | null> {
    const history = await this.#tx<{ kind: string; before: Row[string]; after: Row[string]; name: string; source: string | null; session_id: string | null; recorded_at: string; performed_at: string }[]>`
      SELECT ch.kind, ch.before -> ${column} AS before, ch.after -> ${column} AS after,
             o.name, o.source, o.session_id, o.recorded_at, COALESCE(o.performed_at, o.recorded_at) AS performed_at
      FROM changes ch JOIN operations o ON o.id = ch.operation_id
      WHERE ch.entity = ${entity} AND ch.entity_id = ${id} AND ch.after ? ${column} ORDER BY ch.id`;
    const last = history.at(-1);
    if (!last || !editsOf[column]?.includes(last.name)) return null;
    if (last.session_id !== null && last.session_id === this.performed.sessionId) return null;
    // A value the server never held was the device's own, from an earlier edit that was refused or came out
    // differently. It may still have seen what is there now, unless that arrived after it made this edit.
    const held = history.some((change, i) => (change.kind === 'update' && change.before === seen) || (i < history.length - 1 && change.after === seen));
    if (!held && Date.parse(last.recorded_at) <= Date.parse(this.performed.edit.performedAt)) return null;
    return { operation: last.name, source: last.source, performedAt: last.performed_at };
  }

  async update(entity: Entity, id: string, patch: Row): Promise<void> {
    const columns = Object.keys(patch);
    const [current] = await this.#tx<Row[]>`
      SELECT ${this.#tx(columns)} FROM ${this.#tx(tables[entity])} WHERE id = ${id} FOR UPDATE`;
    if (!current) throw new Rejection('not_found', `That ${entity} no longer exists.`);

    const changed = columns.filter((column) => current[column] !== patch[column]);
    if (changed.length === 0) return;

    const before: Row = {};
    const after: Row = {};
    for (const column of changed) {
      before[column] = current[column] ?? null;
      after[column] = patch[column] ?? null;
    }
    await this.#tx`UPDATE ${this.#tx(tables[entity])} SET ${this.#tx(after)} WHERE id = ${id}`;
    this.#changes.push({ entity, entityId: id, kind: 'update', before, after });
  }

  /** Deletes a row if it is there, keeping what it held. Only link rows (a tag on a task) and untouched next occurrences are deleted. */
  async delete(entity: Entity, id: string): Promise<void> {
    const [current] = await this.#tx<Row[]>`DELETE FROM ${this.#tx(tables[entity])} WHERE id = ${id} RETURNING *`;
    if (!current) return;
    const { id: _id, ...before } = current;
    this.#changes.push({ entity, entityId: id, kind: 'delete', before, after: null });
  }
}
