import { isProjectKind, normaliseNote, normaliseTitle, OperationName, ProjectStatus, titleProblem, type ProjectKind } from '@salamifocus/domain';
import * as args from './arguments.ts';
import type { Entity, Mutations, Row } from './mutations.ts';
import type { OperationDefinition } from './operations.ts';
import { checkName, checkPosition } from './organisation.ts';
import { Rejection } from './rejection.ts';

/** Records to create, each after anything it is in. */
export interface ImportOmniFocusArgs {
  folders: { folderId: string; name: string; parentId: string | null; position: string }[];
  projects: {
    projectId: string;
    name: string;
    kind: ProjectKind;
    status: typeof ProjectStatus.active | typeof ProjectStatus.paused;
    folderId: string | null;
    position: string;
    deferUntil: string | null;
    dueAt: string | null;
  }[];
  tags: { tagId: string; name: string; parentId: string | null; position: string }[];
  tasks: {
    taskId: string;
    projectId: string | null;
    parentId: string | null;
    title: string;
    note: string;
    /** Null for a task in the Inbox that is not beneath another. */
    position: string | null;
    createdAt: string;
    deferUntil: string | null;
    dueAt: string | null;
    flagged: boolean;
    tags: { taskTagId: string; tagId: string }[];
  }[];
}

function list<T>(input: Record<string, unknown>, key: string, read: (item: Record<string, unknown>) => T): T[] {
  const value = input[key];
  if (!Array.isArray(value)) throw new Rejection('invalid_arguments', `${key} must be a list.`);
  return value.map((item) => read(args.record(item)));
}

/** The values given, leaving a new row's other columns as they start out. */
const given = (values: Row): Row => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));

/**
 * Creates everything an OmniFocus export holds that is still to be done. Each record's id is worked out from its id in
 * OmniFocus, so importing the same database twice is refused rather than doubling it. Applied by the server's
 * import command, never through a client's sync queue.
 */
export const importOmniFocus: OperationDefinition<ImportOmniFocusArgs> = {
  name: OperationName.importOmniFocus,
  parse(input, now) {
    const a = args.record(input);
    return {
      folders: list(a, 'folders', (f) => ({
        folderId: args.uuid(f, 'folderId'),
        name: checkName(args.text(f, 'name')),
        parentId: args.nullableUuid(f, 'parentId') ?? null,
        position: checkPosition(args.text(f, 'position')),
      })),
      projects: list(a, 'projects', (p) => {
        if (!isProjectKind(p.kind)) throw new Rejection('invalid_arguments', 'kind must be "project" or "single_actions".');
        return {
          projectId: args.uuid(p, 'projectId'),
          name: checkName(args.text(p, 'name')),
          kind: p.kind,
          status: p.status === ProjectStatus.paused ? ProjectStatus.paused : ProjectStatus.active,
          folderId: args.nullableUuid(p, 'folderId') ?? null,
          position: checkPosition(args.text(p, 'position')),
          deferUntil: args.nullableTime(p, 'deferUntil'),
          dueAt: args.nullableTime(p, 'dueAt'),
        };
      }),
      tags: list(a, 'tags', (t) => ({
        tagId: args.uuid(t, 'tagId'),
        name: checkName(args.text(t, 'name')),
        parentId: args.nullableUuid(t, 'parentId') ?? null,
        position: checkPosition(args.text(t, 'position')),
      })),
      tasks: list(a, 'tasks', (t) => {
        const title = args.text(t, 'title');
        const problem = titleProblem(title);
        if (problem) throw new Rejection('invalid_title', problem);
        return {
          taskId: args.uuid(t, 'taskId'),
          projectId: args.nullableUuid(t, 'projectId') ?? null,
          parentId: args.nullableUuid(t, 'parentId') ?? null,
          title: normaliseTitle(title),
          note: normaliseNote(args.text(t, 'note')),
          position: t.position === null ? null : checkPosition(args.text(t, 'position')),
          createdAt: args.timestamp(t, 'createdAt', now),
          deferUntil: args.nullableTime(t, 'deferUntil'),
          dueAt: args.nullableTime(t, 'dueAt'),
          flagged: t.flagged === true,
          tags: list(t, 'tags', (link) => ({ taskTagId: args.uuid(link, 'taskTagId'), tagId: args.uuid(link, 'tagId') })),
        };
      }),
    };
  },
  async apply(mutations: Mutations, { folders, projects, tags, tasks }) {
    const create = async (entity: Entity, id: string, values: Row) => {
      if (await mutations.exists(entity, id)) {
        throw new Rejection('already_exists', 'This OmniFocus database has already been imported. Importing it again needs an empty system.');
      }
      await mutations.create(entity, id, given(values));
    };
    for (const f of folders) await create('folder', f.folderId, { name: f.name, parent_id: f.parentId, position: f.position });
    for (const p of projects) {
      await create('project', p.projectId, {
        name: p.name,
        kind: p.kind,
        status: p.status === ProjectStatus.active ? null : p.status,
        folder_id: p.folderId,
        position: p.position,
        defer_until: p.deferUntil,
        due_at: p.dueAt,
      });
    }
    for (const t of tags) await create('tag', t.tagId, { name: t.name, parent_id: t.parentId, position: t.position });
    for (const t of tasks) {
      await create('task', t.taskId, {
        title: t.title,
        note: t.note || null,
        project_id: t.projectId,
        parent_id: t.parentId,
        position: t.position,
        created_at: t.createdAt,
        defer_until: t.deferUntil,
        due_at: t.dueAt,
        flagged: t.flagged || null,
      });
      for (const link of t.tags) await create('task_tag', link.taskTagId, { task_id: t.taskId, tag_id: link.tagId });
    }
  },
};
