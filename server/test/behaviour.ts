import { readdirSync, readFileSync } from 'node:fs';
import { settingsId, type Unavailable, type Visibility } from '@salamifocus/domain';
import type { Sql } from '../src/db.ts';

// Loads the client-neutral behaviour fixtures (see fixtures/README.md) and
// seeds their records. Shared by the server tests and the web end-to-end tests.

type Row = Record<string, unknown> & { id: string };

export interface ExpectedPerspective {
  perspective: 'inbox' | 'projects' | 'tags' | 'flagged' | 'personal' | 'work' | 'agendas' | 'forecast';
  /** Inbox, Flagged and Forecast have no sidebar, so nothing to select. */
  selection: string[];
  /** Absent means the perspective's default: Remaining, or Available for Flagged. */
  visibility?: Visibility;
  groups: { id: string; tasks: { id: string; depth: number }[] }[];
  /** For Actionable and Agendas: the sidebar's entries, top to bottom, with their nesting depth (1 at the top level). */
  sidebar?: { id: string; depth: number }[];
  /** For Forecast: its headings, top to bottom (`past`, `today`, a day's date, or `future`). */
  sections?: string[];
}

export interface Example {
  name: string;
  clock: string;
  /** The device's time zone (an IANA name), where what is expected depends on it. */
  timeZone?: string;
  records: Partial<Record<(typeof tables)[number], Row[]>> & { settings?: Record<string, string | null> };
  /** A task the user completes at the clock, with everything beneath it, before what is expected holds. */
  completes?: string;
  expect: {
    unavailable: Record<string, Unavailable[]>;
    perspectives: ExpectedPerspective[];
    /** Every task the completion creates. */
    created?: CreatedTask[];
  };
}

/** A task a completion creates, by the columns every client must agree on, with the links to its tags. */
export interface CreatedTask {
  id: string;
  title: string;
  note: string;
  project_id: string;
  parent_id: string | null;
  defer_until: string | null;
  due_at: string | null;
  repeat_mode: string | null;
  repeat_time_zone: string | null;
  repeat_day: number | null;
  tags: { id: string; tag_id: string }[];
}

/** Rows of tasks and their links to tags as `CreatedTask`s in id order, with the fixtures' own ids, to compare. */
export function comparable(rows: Record<string, unknown>[], links: Record<string, unknown>[], ids: Ids): CreatedTask[] {
  const name = (value: unknown) => (typeof value === 'string' ? (ids.name(value) ?? value) : null);
  const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
  return rows
    .map((row) => ({
      id: row.id as string,
      title: row.title as string,
      note: (row.note ?? '') as string,
      project_id: name(row.project_id) as string,
      parent_id: name(row.parent_id),
      defer_until: (row.defer_until ?? null) as string | null,
      due_at: (row.due_at ?? null) as string | null,
      repeat_mode: (row.repeat_mode ?? null) as string | null,
      repeat_time_zone: (row.repeat_time_zone ?? null) as string | null,
      repeat_day: (row.repeat_day ?? null) as number | null,
      tags: links
        .filter((link) => link.task_id === row.id)
        .map((link) => ({ id: link.id as string, tag_id: name(link.tag_id) as string }))
        .sort(byId),
    }))
    .sort(byId);
}

/** The same form for the tasks an example expects. */
export function expectedCreated({ expect: { created = [] } }: Example, ids: Ids): CreatedTask[] {
  const links = created.flatMap((task) => task.tags.map((link) => ({ ...link, task_id: task.id })));
  return comparable(created.map((task) => ({ ...task })), links, ids);
}

/**
 * Forecast in the fixtures' terms, keeping only the tasks an example seeded (Forecast lists every dated task in
 * the database, and examples share one), and the headings those keep. Today is always shown.
 */
export function ownForecast(
  sections: { id: string; due: string[]; deferred: string[] }[],
  ids: Ids,
): Required<Pick<ExpectedPerspective, 'sections' | 'groups'>> {
  const own = (tasks: string[]) => tasks.flatMap((uuid) => {
    const id = ids.name(uuid);
    return id === undefined ? [] : [{ id, depth: 1 }];
  });
  const kept = sections.flatMap(({ id, due, deferred }) => {
    const groups = [
      { id: `${id}/due`, tasks: own(due) },
      { id: `${id}/deferred`, tasks: own(deferred) },
    ].filter((group) => group.tasks.length > 0);
    const emptied = groups.length === 0 && due.length + deferred.length > 0;
    return emptied && id !== 'today' ? [] : [{ id, groups }];
  });
  return { sections: kept.map((section) => section.id), groups: kept.flatMap((section) => section.groups) };
}

export interface Scenario {
  scenario: string;
  file: string;
  examples: Example[];
}

// Parents before children, so references resolve as rows go in.
const tables = ['folders', 'projects', 'tags', 'tasks', 'task_tags'] as const;
const selfReferencing: Partial<Record<(typeof tables)[number], string>> = { folders: 'parent_id', tags: 'parent_id', tasks: 'parent_id' };

const directory = new URL('../../fixtures/', import.meta.url);

export function loadScenarios(): Scenario[] {
  return readdirSync(directory)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => ({ ...(JSON.parse(readFileSync(new URL(file, directory), 'utf8')) as Omit<Scenario, 'file'>), file }));
}

const isUuid = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

/** Fresh UUIDs for an example's short ids, both ways round. An id that is already a UUID is kept. */
export class Ids {
  readonly #uuids = new Map<string, string>();
  readonly #names = new Map<string, string>();

  uuid(name: string): string {
    let uuid = this.#uuids.get(name);
    if (!uuid) {
      uuid = isUuid(name) ? name : crypto.randomUUID();
      this.#uuids.set(name, uuid);
      this.#names.set(uuid, name);
    }
    return uuid;
  }

  name(uuid: string): string | undefined {
    return this.#names.get(uuid);
  }

  get all(): string[] {
    return [...this.#uuids.values()];
  }
}

/** Writes an example's records, each with a fresh id, and returns the ids given. */
export async function seed(sql: Sql, example: Example): Promise<Ids> {
  const ids = new Ids();
  const resolve = (row: Row) =>
    Object.fromEntries(
      Object.entries(row).map(([column, value]) => [column, (column === 'id' || column.endsWith('_id')) && typeof value === 'string' ? ids.uuid(value) : value]),
    );
  await sql.begin(async (tx) => {
    for (const table of tables) {
      const rows = (example.records[table] ?? []).map(resolve);
      const parent = selfReferencing[table];
      for (const row of rows) {
        // A row's parent may come later in the list, so self-references are filled in afterwards.
        const values = parent ? { ...row, [parent]: null } : row;
        await tx`INSERT INTO ${tx(table)} ${tx(values as Record<string, never>)}`;
      }
      if (parent) {
        for (const row of rows) if (row[parent]) await tx`UPDATE ${tx(table)} SET ${tx(parent)} = ${row[parent] as string} WHERE id = ${row.id as string}`;
      }
    }
    // Settings are a single row that already exists, so an example's settings change it.
    if (example.records.settings) await tx`UPDATE settings SET ${tx(resolve(example.records.settings as Row) as Record<string, never>)} WHERE id = ${settingsId}`;
  });
  return ids;
}

/** Deletes what `seed` wrote, and what completing a task in it created, for runs that share one database with other tests. */
export async function unseed(sql: Sql, ids: Ids): Promise<void> {
  const uuids = ids.all;
  await sql.begin(async (tx) => {
    await tx`UPDATE settings SET personal_folder_id = NULL WHERE personal_folder_id IN ${tx(uuids)}`;
    await tx`UPDATE settings SET work_folder_id = NULL WHERE work_folder_id IN ${tx(uuids)}`;
    await tx`UPDATE settings SET people_tag_id = NULL WHERE people_tag_id IN ${tx(uuids)}`;
    await tx`DELETE FROM task_tags WHERE task_id IN (SELECT id FROM tasks WHERE project_id IN ${tx(uuids)})`;
    await tx`DELETE FROM tasks WHERE project_id IN ${tx(uuids)}`;
    for (const table of [...tables].reverse()) await tx`DELETE FROM ${tx(table)} WHERE id IN ${tx(uuids)}`;
  });
}
