import { comparePositions, ConflictKind, type ConflictDetails, type ConflictEdit } from '@salamifocus/domain';
import type { Entity, Mutations, Row } from './mutations.ts';
import { positionAfter } from './positions.ts';
import { untouchedSuccessor } from './recurrence.ts';

// Keeping work findable when what it was put in has been completed, dropped or deleted on another device.

/** Where a task is: in a project or none, and beneath another task or at the top. */
export interface Place {
  projectId: string | null;
  parentId: string | null;
}

/** What became of something that work was put in, by the column that says so. */
const ends = { deleted_at: 'deleted', completed_at: 'completed', dropped_at: 'dropped' } as const;
type EndColumn = keyof typeof ends;

const endOf = (row: Row) => (Object.keys(ends) as EndColumn[]).find((column) => row[column] !== null && row[column] !== undefined);

/** Something that work was put in, which is finished or gone. */
interface Closed {
  entity: Entity;
  id: string;
  /** Undefined when it does not exist at all, as when creating it was refused. */
  end: EndColumn | undefined;
}

/** Something the current operation is about to finish or delete. */
export interface Closing {
  entity: 'task' | 'project';
  row: Row;
  end: EndColumn;
  /** When the device did so. */
  at: string;
}

interface Landing extends Place {
  /** The nearest thing it was to be in that is finished or gone, or null when it can go where it was meant to. */
  closed: Closed | null;
  /** The task it was somewhere beneath that is now a sibling, to be put after. */
  after: Row | null;
}

/**
 * The nearest place to the one given where work can still be found: beneath the nearest task that is neither finished
 * nor gone, nor inside anything that is, or else at the top of the project, or in none when that is closed too.
 * `closing` counts as closed already; `closes` says whether something finished or gone does, if not always.
 */
export async function nearestOpenPlace(
  mutations: Mutations,
  { projectId, parentId }: Place,
  { closing, closes = async () => true }: { closing?: Closing; closes?: (above: Closed & { end: EndColumn }) => Promise<boolean> } = {},
): Promise<Landing> {
  const endFor = async (entity: Entity, row: Row) => {
    const end = closing?.entity === entity && closing.row.id === row.id ? closing.end : endOf(row);
    return end && (await closes({ entity, id: row.id as string, end })) ? end : undefined;
  };
  const parent = parentId === null ? null : await mutations.read('task', parentId);
  const landing: Landing = { projectId, parentId: parent ? parentId : null, closed: null, after: null };
  if (parentId !== null && !parent) landing.closed = { entity: 'task', id: parentId, end: undefined };

  const seen = new Set<string>();
  for (let above = parent; above && !seen.has(above.id as string); above = above.parent_id === null ? null : await mutations.read('task', above.parent_id as string)) {
    seen.add(above.id as string);
    const end = await endFor('task', above);
    if (!end) continue;
    landing.closed ??= { entity: 'task', id: above.id as string, end };
    landing.after = above;
    landing.parentId = above.parent_id as string | null;
  }

  // The task it goes beneath may have moved to another project meanwhile, and takes what is beneath it along.
  if (parent) landing.projectId = parent.project_id as string | null;
  if (landing.projectId === null) return landing;
  const project = await mutations.read('project', landing.projectId);
  const end = project ? await endFor('project', project) : undefined;
  if (project && !end) return landing;
  return { projectId: null, parentId: null, closed: landing.closed ?? { entity: 'project', id: landing.projectId, end }, after: null };
}

/** A position in a place, after a given sibling or else last; null in the Inbox, which has no order of its own. */
export async function positionIn(mutations: Mutations, { projectId, parentId }: Place, after: Row | null): Promise<string | null> {
  if (projectId === null && parentId === null) return null;
  const siblings = (await mutations.list('task', { column: 'project_id', value: projectId })).filter((t) => t.parent_id === parentId);
  return positionAfter(siblings, (after?.position as string | null | undefined) ?? null);
}

/** Takes a task's children, to any depth, to the project it has moved to, keeping their places beneath it. */
export async function moveChildren(mutations: Mutations, taskId: string, from: string | null, to: string | null): Promise<void> {
  if (from === to) return;
  const tasks = await mutations.list('task', { column: 'project_id', value: from });
  const moved = new Set([taskId]);
  // A Set grows as it is walked, so this reaches every depth.
  for (const id of moved) {
    for (const t of tasks) {
      if (t.parent_id !== id || moved.has(t.id as string)) continue;
      moved.add(t.id as string);
      await mutations.update('task', t.id as string, { project_id: to });
    }
  }
}

/** Tells the user that something is not where it was put, since that has been finished or deleted elsewhere. */
export async function raiseRelocated(
  mutations: Mutations,
  { entity, id }: { entity: Entity; id: string },
  { before, after, closed, edit, other }: { before: Row; after: Row; closed: Closed; edit: ConflictEdit | null; other: ConflictEdit | null },
): Promise<void> {
  const columns = Object.keys(before).filter((column) => before[column] !== after[column]);
  const only = (row: Row) => Object.fromEntries(columns.map((column) => [column, row[column] ?? null]));
  await mutations.raise(ConflictKind.relocated, entity, id, {
    edit: edit ?? mutations.performed.edit,
    other,
    changes: [{ entity, entityId: id, kind: 'update', before: only(before), after: only(after) }],
    container: { entity: closed.entity, id: closed.id, ...(closed.end ? { became: ends[closed.end] } : {}) },
  });
}

/** The operation that finished or deleted something. */
export const closedBy = async (mutations: Mutations, { entity, id, end }: Closed): Promise<ConflictEdit | null> => (end ? mutations.lastEdit(entity, id, [end]) : null);

/** A task's place as its row holds it, with its position there so that it can be put back exactly. */
const asRow = ({ projectId, parentId }: Place, position: string | null): Row => ({ project_id: projectId, parent_id: parentId, position });

/** Tells the user that a task has landed somewhere other than where it was put. */
export async function raiseLanded(mutations: Mutations, taskId: string, meant: Place & { position: string | null }, landing: Landing & { position: string | null }): Promise<void> {
  if (!landing.closed) return;
  const other = await closedBy(mutations, landing.closed);
  await raiseRelocated(mutations, { entity: 'task', id: taskId }, { before: asRow(meant, meant.position), after: asRow(landing, landing.position), closed: landing.closed, edit: mutations.performed.edit, other });
}

/**
 * Called before a device's operation finishes or deletes something along with the tasks in it. `known` is which of
 * those tasks it took along on the device. Others still to do were added elsewhere, so nobody has agreed to finish or
 * delete them: they move out to the nearest open place. And any that have left since stay as they are. The user is
 * told of both. Without `known`, everything there goes. The next occurrence of a known task that has been completed
 * elsewhere goes too, since its repeat was to end, unless something has been done to it.
 */
export async function keepUnseen(mutations: Mutations, closing: Closing, known: readonly string[] | undefined): Promise<void> {
  if (!known) return;
  const { entity, row } = closing;
  const projectId = (entity === 'project' ? row.id : row.project_id) as string | null;
  const tasks = (await mutations.list('task', { column: 'project_id', value: projectId })).sort((a, b) =>
    comparePositions({ id: a.id as string, position: a.position as string | null }, { id: b.id as string, position: b.position as string | null }),
  );
  const expected = new Set(known);
  for (const t of tasks) {
    if (!known.includes(t.id as string) || (t.completed_at === null && t.dropped_at === null)) continue;
    for (const next of await untouchedSuccessor(mutations, t)) expected.add(next.id as string);
  }
  const added: Row[] = [];
  const going = new Set([entity === 'project' ? null : (row.id as string)]);
  for (const id of going) {
    for (const t of tasks) {
      // Nothing beneath a dropped or deleted task is still to do.
      if (t.parent_id !== id || t.deleted_at !== null || t.dropped_at !== null) continue;
      if (t.completed_at === null && !expected.has(t.id as string)) added.push(t);
      else going.add(t.id as string);
    }
  }

  // The last first, as each is put straight after the same one.
  for (const task of added.reverse()) {
    const id = task.id as string;
    const from = { projectId, parentId: task.parent_id as string | null };
    const landing = await nearestOpenPlace(mutations, from, { closing });
    const after = asRow(landing, await positionIn(mutations, landing, landing.after));
    await mutations.update('task', id, after);
    await moveChildren(mutations, id, projectId, landing.projectId);
    const edit = await mutations.lastEdit('task', id, ['project_id', 'parent_id']);
    await raiseRelocated(mutations, { entity: 'task', id }, { before: asRow(from, task.position as string | null), after, closed: landing.closed!, edit, other: mutations.performed.edit });
  }

  await raiseMovedOut(mutations, closing, known);
}

/** Tells the user which tasks a device finished or deleted along with something had been moved out of it by then, so stay as they are. */
export async function raiseMovedOut(mutations: Mutations, closing: Closing, known: readonly string[]): Promise<void> {
  const { row, end, at } = closing;
  for (const id of known) {
    const task = await mutations.read('task', id);
    if (!task || endOf(task) || (await isInside(mutations, task, closing))) continue;
    await mutations.raise(ConflictKind.refused, 'task', id, {
      edit: mutations.performed.edit,
      other: await mutations.lastEdit('task', id, ['project_id', 'parent_id']),
      changes: [{ entity: 'task', entityId: id, kind: 'update', before: { [end]: null }, after: { [end]: at } }],
      reason: `It had been moved out of “${(row.title ?? row.name) as string}” by then.`,
    });
  }
}

/** Whether a task is in a project, or somewhere beneath another task. */
async function isInside(mutations: Mutations, task: Row, { entity, row }: Closing): Promise<boolean> {
  if (entity === 'project') return task.project_id === row.id;
  const seen = new Set<string>();
  for (let id = task.parent_id as string | null; id !== null && !seen.has(id); id = ((await mutations.read('task', id))?.parent_id as string | null | undefined) ?? null) {
    if (id === row.id) return true;
    seen.add(id);
  }
  return false;
}

/**
 * Called when things have been brought back: returns what had been moved out of them to where it was, unless it has
 * moved again since, and deals with the conflicts about that. If where it was is still finished or gone, it stays
 * where it is and is still listed.
 */
export async function putBackIn(mutations: Mutations, broughtBack: ReadonlySet<string>): Promise<void> {
  for (const conflict of await mutations.list('conflict', { column: 'resolved_at', value: null })) {
    const { container, changes } = conflict.details as unknown as ConflictDetails;
    if (conflict.kind !== ConflictKind.relocated || !container) continue;
    const { entityId, before } = changes[0]!;
    // What it was beneath can have been finished along with something further up, which is the one the conflict names.
    if (![container.id, before?.parent_id, before?.project_id].some((id) => broughtBack.has(id as string))) continue;
    const item = { entity: changes[0]!.entity as Entity, id: entityId };
    if (!(await mutations.movedSince(conflict.id as string, item)) && !(await putBack(mutations, item, before as Row))) continue;
    await mutations.update('conflict', conflict.id as string, { resolved_at: mutations.now });
  }
}

/** Returns something to where it was, unless it has been deleted. False when that is not open. */
async function putBack(mutations: Mutations, { entity, id }: { entity: Entity; id: string }, before: Row): Promise<boolean> {
  const row = await mutations.read(entity, id);
  if (!row || row.deleted_at !== null) return true;
  if (entity !== 'task') {
    await mutations.update(entity, id, before);
    return true;
  }
  const was = { ...row, ...before };
  const landing = await nearestOpenPlace(mutations, { projectId: was.project_id as string | null, parentId: was.parent_id as string | null });
  if (landing.closed) return false;
  await mutations.update('task', id, { ...before, project_id: landing.projectId });
  await moveChildren(mutations, id, row.project_id as string | null, landing.projectId);
  return true;
}

/**
 * Called when a device finishes something already finished. What was done first stands; the user is told if that was
 * something else, as when it was dropped on one device and completed on another.
 */
export async function raiseFinished(mutations: Mutations, { entity, row, end, at }: Closing): Promise<void> {
  if (!mutations.performed.shown || row[end] !== null) return;
  const first = row.completed_at === null ? 'dropped_at' : 'completed_at';
  await mutations.raise(ConflictKind.refused, entity, row.id as string, {
    edit: mutations.performed.edit,
    other: await mutations.lastEdit(entity, row.id as string, [first]),
    changes: [{ entity, entityId: row.id as string, kind: 'update', before: { [end]: null }, after: { [end]: at } }],
    reason: `It had already been ${ends[first]}.`,
  });
}

/** Tells the user that reopening a task has brought back something it is in, finished without the device knowing. */
export async function raiseReopened(mutations: Mutations, entity: 'task' | 'project', row: Row, taskId: string): Promise<void> {
  const columns = (['completed_at', 'dropped_at'] as const).filter((column) => row[column] !== null);
  if (columns.length === 0) return;
  await mutations.raise(ConflictKind.reopened, entity, row.id as string, {
    edit: mutations.performed.edit,
    other: await mutations.lastEdit(entity, row.id as string, columns),
    changes: [{ entity, entityId: row.id as string, kind: 'update', before: Object.fromEntries(columns.map((c) => [c, row[c]!])), after: Object.fromEntries(columns.map((c) => [c, null])) }],
    reopenedFor: taskId,
  });
}

/** The nearest folder or tag to one given, going up from it, that has not been deleted; null at the top level. */
export async function nearestSurviving(mutations: Mutations, entity: 'folder' | 'tag', id: string | null): Promise<{ id: string | null; closed: Closed | null }> {
  let closed: Closed | null = null;
  const seen = new Set<string>();
  let next = id;
  while (next !== null && !seen.has(next)) {
    seen.add(next);
    const row = await mutations.read(entity, next);
    if (row && row.deleted_at === null) break;
    closed ??= { entity, id: next, end: row ? 'deleted_at' : undefined };
    next = (row?.parent_id as string | null | undefined) ?? null;
  }
  return { id: next, closed };
}

/** Tells the user that a new folder, project or tag has landed outside the deleted one the device put it in. */
export async function raiseOutside(mutations: Mutations, item: { entity: Entity; id: string }, column: string, meant: string | null, landing: { id: string | null; closed: Closed | null }): Promise<void> {
  if (!landing.closed) return;
  const other = await closedBy(mutations, landing.closed);
  await raiseRelocated(mutations, item, { before: { [column]: meant }, after: { [column]: landing.id }, closed: landing.closed, edit: mutations.performed.edit, other });
}
