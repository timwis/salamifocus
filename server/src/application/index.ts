import {
  actionableView,
  agendasView,
  buildTagTree,
  buildTree,
  deferredUntilColumn,
  droppedAtColumn,
  dueByColumn,
  flaggedCondition,
  forecastView,
  groupByTag,
  inboxConditionFor,
  outlineTasks,
  peopleIn,
  peopleTagColumn,
  placedTags,
  presentCondition,
  projectStatusColumn,
  projectStatusOf,
  scopeFolderColumn,
  settingsId,
  projectShownUnder,
  projectsInSelection,
  pruneOutline,
  shownUnder,
  tagBranch,
  unavailability,
  visibilityCondition,
  Visibility,
  type FolderScope,
  type OrganisationNode,
  type TagNode,
} from '@salamifocus/domain';
import type { Sql, TransactionSql } from '../db.ts';
import { Mutations, type Performed } from './mutations.ts';
import { findOperation } from './operations.ts';
import { raiseRefusal } from './conflicts.ts';
import { Rejection } from './rejection.ts';
import type {
  ActionableOutline,
  AgendasOutline,
  Actor,
  CaptureView,
  Conflict,
  HistoryEntry,
  InboxEntry,
  OperationRecord,
  OperationRequest,
  OperationResult,
  FlaggedTask,
  ForecastSectionView,
  ForecastTask,
  ProjectOutline,
  Settings,
  TagOutline,
  TaskView,
  UntranscribedRecording,
} from './types.ts';

export { Rejection } from './rejection.ts';
export type * from './types.ts';

export interface ApplicationOptions {
  sql: Sql;
  clock?: () => Date;
}

export type Application = ReturnType<typeof createApplication>;

/** How many of a task's children (aliased `t`) are still to do, which is what makes it blocked. The web client counts them the same way, in web/src/queries.ts. */
const unfinishedChildren = (sql: Sql) =>
  sql`(SELECT count(*) FROM tasks c WHERE c.parent_id = t.id AND c.completed_at IS NULL AND c.dropped_at IS NULL AND c.deleted_at IS NULL)::int AS "unfinishedChildren"`;

/** The drop date in effect for a task (aliased `t`). */
const droppedAt = (sql: Sql) => sql.unsafe(droppedAtColumn);

/** The latest defer date among a task (aliased `t`), the unfinished tasks it is beneath and its project, as the clients work it out. */
const deferredUntil = (sql: Sql) => sql.unsafe(deferredUntilColumn);

/** The earliest due date among a task (aliased `t`), the unfinished tasks it is beneath and its project. */
const dueBy = (sql: Sql) => sql.unsafe(dueByColumn);

/** The status of a task's (aliased `t`) project, or null when it has none. */
const projectStatus = (sql: Sql) => sql.unsafe(projectStatusColumn);

/** Limits tasks (aliased `t`) to work still to do, or under Everything to any not deleted, as the clients do. */
const unfinishedUnless = (sql: Sql, visibility: Visibility) => sql.unsafe(visibilityCondition(visibility));

function captureView(row: Record<string, any>): CaptureView {
  return {
    id: row.id,
    taskId: row.task_id,
    text: row.text,
    recordingType: row.recording_type,
    capturedAt: row.captured_at,
    recording: row.recording_received_at
      ? { size: Number(row.recording_size), sha256: row.recording_sha256, receivedAt: row.recording_received_at }
      : null,
    transcription:
      row.transcript_text != null || row.transcription_failure != null
        ? { text: row.transcript_text, transcribedAt: row.transcribed_at, failure: row.transcription_failure, failedAt: row.transcription_failed_at }
        : null,
  };
}

/** The columns captureView reads for a capture's recording and transcription (aliased `r` and `tr`). */
const recordingColumns = (sql: Sql) => sql`
  r.size AS recording_size, r.sha256 AS recording_sha256, r.received_at AS recording_received_at,
  tr.text AS transcript_text, tr.transcribed_at, tr.failure AS transcription_failure, tr.failed_at AS transcription_failed_at`;

/** The ids of other items in a change's values. */
const references = (values: Record<string, unknown> | null) =>
  Object.entries(values ?? {}).flatMap(([column, value]) => (column.endsWith('_id') && typeof value === 'string' ? [value] : []));

/**
 * The application's public operations and queries. Every adapter (the sync
 * upload endpoint now, the agent API later) goes through these, and the test
 * harness drives them directly.
 */
export function createApplication({ sql, clock = () => new Date() }: ApplicationOptions) {
  /** Performs an operation in a transaction of its own, or as part of one given, to stand only if that commits. */
  async function execute(request: OperationRequest, transaction?: TransactionSql): Promise<OperationResult> {
    const { opId, name, actor } = request;
    const perform = async (tx: TransactionSql): Promise<OperationResult> => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${opId}, 0))`;
      const [existing] = await tx<{ outcome: 'applied' | 'rejected'; code: string | null; reason: string | null }[]>`
        UPDATE operations SET deliveries = deliveries + 1 WHERE id = ${opId}
        RETURNING outcome, rejection_code AS code, rejection_reason AS reason`;
      if (existing) {
        return existing.outcome === 'applied'
          ? { opId, outcome: 'applied', duplicate: true }
          : { opId, outcome: 'rejected', code: existing.code ?? '', reason: existing.reason ?? '', duplicate: true };
      }

      const now = clock().toISOString();
      // A client's clock can be ahead, but nothing is performed after it arrives.
      const performedAt = request.performedAt && Date.parse(request.performedAt) < Date.parse(now) ? request.performedAt : now;
      const performed: Performed = { edit: { operation: name, source: request.source ?? null, performedAt }, sessionId: request.sessionId ?? null, seen: request.seen ?? {}, shown: request.attempted !== undefined };
      let mutations = new Mutations(tx, now, performed);
      let rejection: Rejection | null = null;
      try {
        await tx.savepoint(async (sp) => {
          if (request.invalid) throw new Rejection(request.invalid.code, request.invalid.reason);
          const definition = findOperation(name);
          if (!definition) throw new Rejection('unknown_operation', `"${name}" is not an operation.`);
          mutations = new Mutations(sp, now, performed);
          await definition.apply(mutations, definition.parse(request.args, now));
        });
      } catch (error) {
        if (!(error instanceof Rejection)) throw error;
        rejection = error;
        // Nothing the operation did stands, apart from telling the user.
        mutations = new Mutations(tx, now, performed);
        await raiseRefusal(mutations, rejection, request.attempted ?? []);
      }

      await tx`
        INSERT INTO operations ${tx({
          id: opId,
          name,
          actor_type: actor.type,
          actor_id: actor.id,
          session_id: request.sessionId ?? null,
          source: request.source ?? null,
          outcome: rejection ? 'rejected' : 'applied',
          rejection_code: rejection?.code ?? null,
          rejection_reason: rejection?.message ?? null,
          submitted: tx.json((request.submitted ?? request.args ?? null) as never),
          recorded_at: now,
          performed_at: performedAt,
        })}`;

      for (const change of mutations.changes) {
        await tx`
          INSERT INTO changes ${tx({
            operation_id: opId,
            entity: change.entity,
            entity_id: change.entityId,
            kind: change.kind,
            before: change.before ? tx.json(change.before) : null,
            after: change.after ? tx.json(change.after) : null,
          })}`;
      }
      if (rejection) return { opId, outcome: 'rejected', code: rejection.code, reason: rejection.message, duplicate: false };
      return { opId, outcome: 'applied', duplicate: false };
    };
    return transaction ? perform(transaction) : (sql.begin(perform) as Promise<OperationResult>);
  }

  /**
   * Tasks still lacking a project or a tag, oldest first: by default every unfinished one, and under Everything
   * completed and dropped ones too.
   */
  async function inbox(visibility: Visibility = Visibility.remaining): Promise<InboxEntry[]> {
    const now = clock();
    const rows = await sql<(InboxEntry & { unfinishedChildren: number; deferredUntil: string | null; projectStatus: string | null })[]>`
      SELECT t.id, t.title, t.created_at AS "createdAt", t.completed_at AS "completedAt",
             ${droppedAt(sql)}, ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${projectStatus(sql)}
      FROM tasks t WHERE ${sql.unsafe(inboxConditionFor(visibility))} ORDER BY t.created_at, t.id`;
    return rows
      .filter((row) => shownUnder(visibility, unavailability(row, now)))
      .map(({ id, title, createdAt, completedAt, droppedAt }) => ({ id, title, createdAt, completedAt, droppedAt }));
  }

  /** Folders, projects and single-action lists as the Projects sidebar nests them. */
  async function organisation(): Promise<OrganisationNode[]> {
    const [folders, projects] = await Promise.all([
      sql`SELECT id, name, parent_id, position FROM folders WHERE deleted_at IS NULL`,
      sql`SELECT id, name, kind, status, completed_at, dropped_at, folder_id, position FROM projects WHERE deleted_at IS NULL`,
    ]);
    return buildTree(
      folders.map((f) => ({ id: f.id, name: f.name, parentId: f.parent_id, position: f.position })),
      projects.map((p) => ({ id: p.id, name: p.name, kind: p.kind, status: projectStatusOf(p), folderId: p.folder_id, position: p.position })),
    );
  }

  /** Tags as the Tags sidebar nests them. */
  async function tags(): Promise<TagNode[]> {
    const rows = await sql`SELECT id, name, parent_id, position FROM tags WHERE deleted_at IS NULL`;
    return buildTagTree(rows.map((t) => ({ id: t.id, name: t.name, parentId: t.parent_id, position: t.position })));
  }

  /**
   * What the Tags perspective shows for a selected tag: the tasks the
   * visibility shows that carry the tag or any tag beneath it, grouped under
   * each matching tag (so a task can appear more than once), oldest first
   * within a group.
   */
  async function tagged(tagId: string, visibility: Visibility = Visibility.remaining): Promise<TagOutline[]> {
    const tree = await tags();
    const placed = tagBranch(tree, tagId);
    const branch = placed.map((p) => p.tag.id);
    if (branch.length === 0) return [];
    const now = clock();
    const rows = await sql<
      {
        id: string;
        title: string;
        note: string;
        projectId: string | null;
        completedAt: string | null;
        deferUntil: string | null;
        dueAt: string | null;
        dueBy: string | null;
        flagged: boolean;
        tagId: string;
        droppedAt: string | null;
        unfinishedChildren: number;
        deferredUntil: string | null;
        projectStatus: string | null;
      }[]
    >`
      SELECT t.id, t.title, t.note, t.project_id AS "projectId", t.completed_at AS "completedAt", t.defer_until AS "deferUntil", t.due_at AS "dueAt", t.flagged,
             tt.tag_id AS "tagId", ${droppedAt(sql)}, ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${dueBy(sql)}, ${projectStatus(sql)}
      FROM tasks t JOIN task_tags tt ON tt.task_id = t.id
      WHERE ${unfinishedUnless(sql, visibility)} AND t.id IN (SELECT task_id FROM task_tags WHERE tag_id IN ${sql(branch)})
      ORDER BY t.created_at, t.id`;
    const tasks = new Map<string, TagOutline['tasks'][number]>();
    for (const { tagId: rowTag, unfinishedChildren, deferredUntil, projectStatus, ...task } of rows) {
      const existing = tasks.get(task.id);
      if (existing) existing.tagIds.push(rowTag);
      else tasks.set(task.id, { ...task, tagIds: [rowTag], unavailable: unavailability({ completedAt: task.completedAt, droppedAt: task.droppedAt, unfinishedChildren, deferredUntil, projectStatus }, now) });
    }
    const shown = [...tasks.values()].filter((task) => shownUnder(visibility, task.unavailable));
    return groupByTag(placed, shown, (task) => task.tagIds).map(({ tag, path, tasks }) => ({
      tag: { id: tag.id, name: tag.name, path },
      tasks,
    }));
  }

  /** The user's settings: which folder each Actionable perspective shows, and the People tag. */
  async function settings(): Promise<Settings> {
    const [row] = await sql<{ personal: string | null; work: string | null; people: string | null }[]>`
      SELECT ${sql(scopeFolderColumn.personal)} AS personal, ${sql(scopeFolderColumn.work)} AS work, ${sql(peopleTagColumn)} AS people
      FROM settings WHERE id = ${settingsId}`;
    return { folders: { personal: row?.personal ?? null, work: row?.work ?? null }, peopleTagId: row?.people ?? null };
  }

  /**
   * What Agendas shows: the tasks the visibility shows (by default every unfinished one) that carry a tag beneath
   * the People tag, grouped by person in sidebar order with headings below People, oldest first within a group.
   * A task with two people appears under each. Selecting a person shows only their branch. The sidebar holds
   * only the people with tasks shown, their ancestors and the selected person. Empty when no People tag is designated.
   */
  async function agendas(visibility: Visibility = Visibility.remaining, selected: string | null = null): Promise<AgendasOutline> {
    const [{ peopleTagId }, tagTree] = await Promise.all([settings(), tags()]);
    const people = peopleIn(tagTree, peopleTagId);
    const personIds = placedTags(people).map((p) => p.tag.id);
    if (personIds.length === 0) return { peopleTagId, sidebar: [], groups: [] };
    const now = clock();
    const rows = await sql<
      {
        id: string;
        title: string;
        note: string;
        projectId: string | null;
        completedAt: string | null;
        deferUntil: string | null;
        dueAt: string | null;
        dueBy: string | null;
        flagged: boolean;
        tagIds: string[];
        droppedAt: string | null;
        unfinishedChildren: number;
        deferredUntil: string | null;
        projectStatus: string | null;
      }[]
    >`
      SELECT t.id, t.title, t.note, t.project_id AS "projectId", t.completed_at AS "completedAt", t.defer_until AS "deferUntil", t.due_at AS "dueAt", t.flagged,
             ARRAY(SELECT tt.tag_id FROM task_tags tt WHERE tt.task_id = t.id) AS "tagIds",
             ${droppedAt(sql)}, ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${dueBy(sql)}, ${projectStatus(sql)}
      FROM tasks t
      WHERE ${unfinishedUnless(sql, visibility)} AND t.id IN (SELECT task_id FROM task_tags WHERE tag_id IN ${sql(personIds)})
      ORDER BY t.created_at, t.id`;
    const shown = rows
      .map(({ unfinishedChildren, deferredUntil, projectStatus, ...task }) => ({
        ...task,
        unavailable: unavailability({ completedAt: task.completedAt, droppedAt: task.droppedAt, unfinishedChildren, deferredUntil, projectStatus }, now),
      }))
      .filter((task) => shownUnder(visibility, task.unavailable));
    const { groups, sidebar } = agendasView(people, selected, shown, (task) => task.tagIds);
    return { peopleTagId, sidebar, groups: groups.map(({ tag, path, tasks }) => ({ tag: { id: tag.id, name: tag.name, path }, tasks })) };
  }

  /**
   * What Actionable — Personal or Actionable — Work shows: the available tasks in the designated folder and
   * everything inside it, grouped by tag in sidebar order (a task under each of its tags), oldest first within a
   * group. With no tag selected, every group shows, then the tasks with no tag; selecting a tag shows its branch,
   * and selecting `untaggedId` only the untagged tasks. The sidebar holds only the tags with available tasks and
   * their ancestors (and the selected tag). Empty when no folder is designated.
   */
  async function actionable(scope: FolderScope, selected: string | null = null): Promise<ActionableOutline> {
    const [{ folders }, tree, tagTree] = await Promise.all([settings(), organisation(), tags()]);
    const folderId = folders[scope];
    const projectIds = folderId ? projectsInSelection(tree, [folderId]).map((p) => p.id) : [];
    if (folderId === null || projectIds.length === 0) return { folderId, sidebar: actionableView(tagTree, selected, [], () => []).sidebar, groups: [] };
    const now = clock();
    const rows = await sql<
      {
        id: string;
        title: string;
        note: string;
        projectId: string;
        deferUntil: string | null;
        dueAt: string | null;
        dueBy: string | null;
        tagIds: string[];
        droppedAt: string | null;
        unfinishedChildren: number;
        deferredUntil: string | null;
        projectStatus: string | null;
      }[]
    >`
      SELECT t.id, t.title, t.note, t.project_id AS "projectId", t.defer_until AS "deferUntil", t.due_at AS "dueAt",
             ARRAY(SELECT tt.tag_id FROM task_tags tt WHERE tt.task_id = t.id) AS "tagIds",
             ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${dueBy(sql)}, ${projectStatus(sql)}
      FROM tasks t WHERE ${unfinishedUnless(sql, Visibility.available)} AND t.project_id IN ${sql(projectIds)}
      ORDER BY t.created_at, t.id`;
    const available = rows
      .filter((row) => shownUnder(Visibility.available, unavailability({ ...row, completedAt: null, droppedAt: null }, now)))
      .map(({ unfinishedChildren, deferredUntil, projectStatus, droppedAt, ...task }) => task);
    const { groups, sidebar } = actionableView(tagTree, selected, available, (task) => task.tagIds);
    return {
      folderId,
      sidebar,
      groups: groups.map(({ tag, tasks }) => ({
        tag: tag && { id: tag.tag.id, name: tag.tag.name, path: tag.path },
        tasks,
      })),
    };
  }

  /**
   * What the Flagged perspective shows: the tasks the user has flagged that the visibility shows (by default
   * only available ones), oldest first. A task is shown for its own flag only, never one above it.
   */
  async function flagged(visibility: Visibility = Visibility.available): Promise<FlaggedTask[]> {
    const now = clock();
    const rows = await sql<
      {
        id: string;
        title: string;
        note: string;
        projectId: string | null;
        projectName: string | null;
        completedAt: string | null;
        deferUntil: string | null;
        dueAt: string | null;
        dueBy: string | null;
        tagIds: string[];
        droppedAt: string | null;
        unfinishedChildren: number;
        deferredUntil: string | null;
        projectStatus: string | null;
      }[]
    >`
      SELECT t.id, t.title, t.note, t.project_id AS "projectId", p.name AS "projectName", t.completed_at AS "completedAt",
             t.defer_until AS "deferUntil", t.due_at AS "dueAt", ARRAY(SELECT tt.tag_id::text FROM task_tags tt WHERE tt.task_id = t.id ORDER BY tt.tag_id) AS "tagIds",
             ${droppedAt(sql)}, ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${dueBy(sql)}, ${projectStatus(sql)}
      FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
      WHERE ${sql.unsafe(flaggedCondition)} AND ${unfinishedUnless(sql, visibility)}
      ORDER BY t.created_at, t.id`;
    return rows
      .map(({ unfinishedChildren, deferredUntil, projectStatus, ...task }) => ({
        ...task,
        unavailable: unavailability({ completedAt: task.completedAt, droppedAt: task.droppedAt, unfinishedChildren, deferredUntil, projectStatus }, now),
      }))
      .filter((task) => shownUnder(visibility, task.unavailable));
  }

  /**
   * What the Forecast perspective shows in a time zone: the unfinished tasks placed on days by their effective
   * defer and due dates (see `forecastView`). The server keeps no record of the user's zone, so it is given one.
   */
  async function forecast(timeZone: string): Promise<ForecastSectionView[]> {
    const now = clock();
    const rows = await sql<
      {
        id: string;
        title: string;
        note: string;
        projectId: string | null;
        projectName: string | null;
        createdAt: string;
        deferUntil: string | null;
        dueAt: string | null;
        dueBy: string | null;
        flagged: boolean;
        tagIds: string[];
        droppedAt: string | null;
        unfinishedChildren: number;
        deferredUntil: string | null;
        projectStatus: string | null;
      }[]
    >`
      SELECT * FROM (
        SELECT t.id, t.title, t.note, t.project_id AS "projectId", p.name AS "projectName", t.created_at AS "createdAt",
               t.defer_until AS "deferUntil", t.due_at AS "dueAt", t.flagged, ARRAY(SELECT tt.tag_id::text FROM task_tags tt WHERE tt.task_id = t.id ORDER BY tt.tag_id) AS "tagIds",
               ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${dueBy(sql)}, ${projectStatus(sql)}
        FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
        WHERE ${unfinishedUnless(sql, Visibility.remaining)}
      ) dated
      WHERE "deferredUntil" IS NOT NULL OR "dueBy" IS NOT NULL
      ORDER BY "createdAt", id`;
    const tasks: ForecastTask[] = rows.map(({ unfinishedChildren, projectStatus, createdAt, ...task }) => ({
      ...task,
      unavailable: unavailability({ completedAt: null, droppedAt: null, unfinishedChildren, deferredUntil: task.deferredUntil, projectStatus }, now),
    }));
    return forecastView(tasks, (task) => task, now, timeZone);
  }

  /**
   * What the Projects perspective shows for a sidebar selection: each selected
   * project (every project inside a selected folder), in sidebar order, with
   * the tasks the visibility shows in outline order, each followed by its
   * prerequisites. A task whose parent is not shown is shown at the top level.
   */
  async function projects(selection: string[], visibility: Visibility = Visibility.remaining): Promise<ProjectOutline[]> {
    const selected = projectsInSelection(await organisation(), selection).filter((p) => projectShownUnder(visibility, p.status));
    if (selected.length === 0) return [];
    const now = clock();
    const ids = selected.map((p) => p.id);
    const dates = new Map(
      (await sql<{ id: string; deferUntil: string | null; dueAt: string | null }[]>`
        SELECT id, defer_until AS "deferUntil", due_at AS "dueAt" FROM projects WHERE id IN ${sql(ids)}`).map((p) => [p.id, p]),
    );
    const rows = await sql<
      {
        id: string;
        title: string;
        note: string;
        projectId: string;
        parentId: string | null;
        position: string | null;
        completedAt: string | null;
        deferUntil: string | null;
        dueAt: string | null;
        dueBy: string | null;
        flagged: boolean;
        droppedAt: string | null;
        unfinishedChildren: number;
        deferredUntil: string | null;
        projectStatus: string | null;
      }[]
    >`
      SELECT t.id, t.title, t.note, t.project_id AS "projectId", t.parent_id AS "parentId", t.position, t.completed_at AS "completedAt",
             t.defer_until AS "deferUntil", t.due_at AS "dueAt", t.flagged, ${droppedAt(sql)}, ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${dueBy(sql)}, ${projectStatus(sql)}
      FROM tasks t WHERE t.project_id IN ${sql(ids)} AND ${unfinishedUnless(sql, visibility)}`;
    const withAvailability = rows.map((row) => ({
      ...row,
      unavailable: unavailability(row, now),
    }));
    return selected.map((project) => ({
      project: {
        id: project.id,
        name: project.name,
        kind: project.kind,
        status: project.status,
        deferUntil: dates.get(project.id)?.deferUntil ?? null,
        dueAt: dates.get(project.id)?.dueAt ?? null,
      },
      tasks: pruneOutline(
        outlineTasks(withAvailability.filter((row) => row.projectId === project.id)),
        (row) => shownUnder(visibility, row.unavailable),
      ).map(({ task, depth, parentId }) => ({
        id: task.id,
        title: task.title,
        note: task.note,
        parentId,
        depth,
        completedAt: task.completedAt,
        droppedAt: task.droppedAt,
        deferUntil: task.deferUntil,
        dueAt: task.dueAt,
        dueBy: task.dueBy,
        flagged: task.flagged,
        unavailable: task.unavailable,
      })),
    }));
  }

  async function task(id: string): Promise<TaskView | null> {
    const [[row], tagRows, tree] = await Promise.all([
      sql`
        SELECT t.id, t.title, t.note, t.created_at, t.project_id, t.parent_id, t.completed_at, t.defer_until, t.due_at, t.flagged, t.repeat_mode, t.repeat_time_zone, t.repeat_day, c.id AS capture_id, c.text, c.recording_type, c.captured_at,
               ${recordingColumns(sql)},
               ${droppedAt(sql)}, ${unfinishedChildren(sql)}, ${deferredUntil(sql)}, ${dueBy(sql)}, ${projectStatus(sql)}
        FROM tasks t LEFT JOIN captures c ON c.task_id = t.id LEFT JOIN recordings r ON r.id = c.id LEFT JOIN transcriptions tr ON tr.id = c.id
        WHERE t.id = ${id}::uuid AND ${sql.unsafe(presentCondition)}`,
      sql<{ tag_id: string }[]>`SELECT tag_id FROM task_tags WHERE task_id = ${id}::uuid`,
      tags(),
    ]);
    if (!row) return null;
    const tagIds = new Set(tagRows.map((r) => r.tag_id));
    return {
      id: row.id,
      title: row.title,
      note: row.note,
      createdAt: row.created_at,
      projectId: row.project_id,
      parentId: row.parent_id,
      completedAt: row.completed_at,
      droppedAt: row.droppedAt,
      deferUntil: row.defer_until,
      dueAt: row.due_at,
      dueBy: row.dueBy,
      flagged: row.flagged,
      unavailable: unavailability(
        { completedAt: row.completed_at, droppedAt: row.droppedAt, unfinishedChildren: row.unfinishedChildren, deferredUntil: row.deferredUntil, projectStatus: row.projectStatus },
        clock(),
      ),
      repeat: row.repeat_mode ? { mode: row.repeat_mode, timeZone: row.repeat_time_zone, day: row.repeat_day } : null,
      tags: placedTags(tree)
        .filter((p) => tagIds.has(p.tag.id))
        .map((p) => ({ id: p.tag.id, name: p.tag.name, path: p.path })),
      capture: row.capture_id ? captureView({ ...row, id: row.capture_id, task_id: row.id }) : null,
    };
  }

  /** A capture and, for a voice capture, whether its recording has arrived and what it was heard to say. */
  async function capture(id: string): Promise<CaptureView | null> {
    const [row] = await sql`
      SELECT c.id, c.task_id, c.text, c.recording_type, c.captured_at, ${recordingColumns(sql)}
      FROM captures c LEFT JOIN recordings r ON r.id = c.id LEFT JOIN transcriptions tr ON tr.id = c.id
      WHERE c.id = ${id}::uuid`;
    return row ? captureView(row) : null;
  }

  /** Voice captures whose recordings have arrived but have no transcript, in the order they arrived. */
  async function untranscribedRecordings(): Promise<UntranscribedRecording[]> {
    const rows = await sql<{ id: string; recording_type: string; failed: boolean }[]>`
      SELECT c.id, c.recording_type, tr.failure IS NOT NULL AS failed
      FROM captures c JOIN recordings r ON r.id = c.id LEFT JOIN transcriptions tr ON tr.id = c.id
      WHERE tr.text IS NULL
      ORDER BY r.received_at, c.id`;
    return rows.map((row) => ({ captureId: row.id, recordingType: row.recording_type, failed: row.failed }));
  }

  /**
   * Names the user may say in a voice capture, to help transcription spell them: people first, then projects
   * still open, then other tags, each in sidebar order.
   */
  async function vocabulary(): Promise<string[]> {
    const [tree, { peopleTagId }, projectRows] = await Promise.all([
      tags(),
      settings(),
      sql<{ name: string }[]>`
        SELECT name FROM projects
        WHERE completed_at IS NULL AND dropped_at IS NULL AND deleted_at IS NULL
        ORDER BY position, id`,
    ]);
    const people = placedTags(peopleIn(tree, peopleTagId)).map((p) => p.tag.name);
    const others = placedTags(tree).map((p) => p.tag.name);
    return [...new Set([...people, ...projectRows.map((row) => row.name), ...others])];
  }

  /** Of these captures, the voice captures whose recordings have not been recorded as received. */
  async function unrecordedVoiceCaptures(ids: readonly string[]): Promise<CaptureView[]> {
    if (ids.length === 0) return [];
    const rows = await sql`
      SELECT c.id, c.task_id, c.text, c.recording_type, c.captured_at
      FROM captures c LEFT JOIN recordings r ON r.id = c.id
      WHERE c.id IN ${sql(ids)} AND c.recording_type IS NOT NULL AND r.id IS NULL`;
    return rows.map(captureView);
  }

  /**
   * Applied operations that changed the task, its capture or its tags, or else the folder, project or tag, in the
   * order they were applied, so each one's before values are what the one before it left.
   */
  async function history(id: string): Promise<HistoryEntry[]> {
    const rows = await sql`
      SELECT o.id AS op_id, o.name, o.actor_type, o.actor_id, o.source, o.recorded_at,
             COALESCE(o.performed_at, o.recorded_at) AS performed_at,
             ch.entity, ch.entity_id, ch.kind, ch.before, ch.after
      FROM changes ch JOIN operations o ON o.id = ch.operation_id
      WHERE (ch.entity IN ('task', 'folder', 'project', 'tag') AND ch.entity_id = ${id}::uuid)
         OR (ch.entity IN ('capture', 'recording', 'transcription') AND ch.entity_id IN (SELECT id FROM captures WHERE task_id = ${id}::uuid))
         OR (ch.entity = 'task_tag' AND COALESCE(ch.after, ch.before)->>'task_id' = ${id})
      ORDER BY o.recorded_at, ch.id`;
    const entries = new Map<string, HistoryEntry>();
    for (const row of rows) {
      let entry = entries.get(row.op_id);
      if (!entry) {
        entry = {
          opId: row.op_id,
          operation: row.name,
          actor: { type: row.actor_type, id: row.actor_id } as Actor,
          source: row.source,
          performedAt: row.performed_at,
          recordedAt: row.recorded_at,
          changes: [],
          names: {},
        };
        entries.set(row.op_id, entry);
      }
      entry.changes.push({ entity: row.entity, entityId: row.entity_id, kind: row.kind, before: row.before, after: row.after });
    }
    const names = await namesOf(rows.flatMap((row) => [...references(row.before), ...references(row.after)]));
    for (const entry of entries.values()) {
      const referred = entry.changes.flatMap((change) => [...references(change.before), ...references(change.after)]);
      entry.names = Object.fromEntries(referred.flatMap((ref) => (names.has(ref) ? [[ref, names.get(ref)!]] : [])));
    }
    return [...entries.values()];
  }

  /** What projects, folders, tags and tasks are called now, deleted ones included, by id. */
  async function namesOf(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const among = sql`WHERE id IN ${sql([...new Set(ids)])}`;
    const rows = await sql<{ id: string; name: string }[]>`
      SELECT id, name FROM projects ${among} UNION ALL SELECT id, name FROM folders ${among}
      UNION ALL SELECT id, name FROM tags ${among} UNION ALL SELECT id, title FROM tasks ${among}`;
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /** The edits that met something done on another device, oldest first, until the user has dealt with them. */
  async function conflicts(): Promise<Conflict[]> {
    return sql<Conflict[]>`
      SELECT id, kind, entity, entity_id AS "entityId", details, raised_at AS "raisedAt"
      FROM conflicts WHERE resolved_at IS NULL ORDER BY raised_at, id`;
  }

  async function operation(opId: string): Promise<OperationRecord | null> {
    const [row] = await sql`SELECT * FROM operations WHERE id = ${opId}`;
    if (!row) return null;
    return {
      opId: row.id,
      operation: row.name,
      actor: { type: row.actor_type, id: row.actor_id } as Actor,
      source: row.source,
      outcome: row.outcome,
      rejectionCode: row.rejection_code,
      rejectionReason: row.rejection_reason,
      submitted: row.submitted,
      deliveries: row.deliveries,
      recordedAt: row.recorded_at,
    };
  }

  return {
    execute,
    inbox,
    organisation,
    projects,
    tags,
    tagged,
    flagged,
    forecast,
    settings,
    actionable,
    agendas,
    task,
    capture,
    unrecordedVoiceCaptures,
    untranscribedRecordings,
    vocabulary,
    history,
    conflicts,
    operation,
  };
}
