import { isTimeZone } from '@salamifocus/domain';

// Reads the file investigation/omnifocus/scripts/export.js makes from an OmniFocus database (ADR 0002), checking all
// of it first, so an import never gets part way through a file it cannot make sense of.

/** Why a file cannot be imported. */
export class ExportProblem extends Error {}

type Reader<T> = (value: unknown, where: string) => T;
type Read<R> = R extends Reader<infer T> ? T : never;

function wrong(where: string, expected: string): never {
  throw new ExportProblem(`This OmniFocus export cannot be read: ${where} should be ${expected}.`);
}

// Postgres cannot store NUL characters or half of a surrogate pair.
const text: Reader<string> = (value, where) => (typeof value === 'string' ? value.replaceAll('\u0000', '').toWellFormed() : wrong(where, 'text'));
const yesOrNo: Reader<boolean> = (value, where) => (typeof value === 'boolean' ? value : wrong(where, 'true or false'));
const amount: Reader<number> = (value, where) => (typeof value === 'number' ? value : wrong(where, 'a number'));
const time: Reader<string> = (value, where) => {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? wrong(where, 'a time') : new Date(parsed).toISOString();
};
const zone: Reader<string> = (value, where) => (typeof value === 'string' && isTimeZone(value) ? value : wrong(where, 'a time zone'));
const oneOf =
  <T extends string>(...options: T[]): Reader<T> =>
  (value, where) =>
    options.find((option) => option === value) ?? wrong(where, options.join(' or '));
const optional =
  <T>(read: Reader<T>): Reader<T | null> =>
  (value, where) =>
    value === null || value === undefined ? null : read(value, where);
const list =
  <T>(read: Reader<T>): Reader<T[]> =>
  (value, where) =>
    Array.isArray(value) ? value.map((item, index) => read(item, `${where}[${index}]`)) : wrong(where, 'a list');
const object =
  <T>(fields: { [K in keyof T]: Reader<T[K]> }): Reader<T> =>
  (value, where) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return wrong(where, 'an object');
    const names = Object.keys(fields) as (keyof T & string)[];
    return Object.fromEntries(names.map((name) => [name, fields[name]((value as Record<string, unknown>)[name], where ? `${where}.${name}` : name)])) as T;
  };

const folder = object({
  id: text,
  name: text,
  parentFolderId: optional(text),
  status: oneOf('Active', 'Dropped'),
  childIds: list(text),
});

const project = object({
  id: text,
  /** The task that holds the project's own dates, note and so on, and has its top-level tasks as children. */
  rootTaskId: text,
  name: text,
  parentFolderId: optional(text),
  status: oneOf('Active', 'OnHold', 'Done', 'Dropped'),
  singleActionList: yesOrNo,
  sequential: yesOrNo,
});

const tag = object({
  id: text,
  name: text,
  childIds: list(text),
  status: oneOf('Active', 'OnHold', 'Dropped'),
});

const repetition = object({ ruleString: text, scheduleType: optional(text), anchorDateKey: optional(text) });

const task = object({
  id: text,
  name: text,
  childIds: list(text),
  tagIds: list(text),
  added: optional(time),
  /** When it was completed or dropped, itself or with something it is in. */
  effectiveCompletedDate: optional(time),
  effectiveDropDate: optional(time),
  deferDate: optional(time),
  dueDate: optional(time),
  plannedDate: optional(time),
  flagged: yesOrNo,
  /** Whether it is flagged, itself or by something it is in. */
  effectiveFlagged: yesOrNo,
  sequential: yesOrNo,
  completedByChildren: yesOrNo,
  note: text,
  estimatedMinutes: optional(amount),
  repetitionRule: optional(repetition),
  attachments: list(object({ name: optional(text) })),
  linkedFileURLs: list(text),
  /** For a task in the Inbox, what it will move into when OmniFocus next cleans up. */
  assignedContainerId: optional(text),
});

const wholeExport = object({
  exportedAt: time,
  source: object({ document: text, timeZone: zone }),
  rootFolderIds: list(text),
  rootTagIds: list(text),
  inboxIds: list(text),
  folders: list(folder),
  projects: list(project),
  tags: list(tag),
  tasks: list(task),
  limitations: list(text),
});

export type OmniFocusExport = Read<typeof wholeExport>;
export type ExportedFolder = Read<typeof folder>;
export type ExportedProject = Read<typeof project>;
export type ExportedTag = Read<typeof tag>;
export type ExportedTask = Read<typeof task>;

export function readExport(value: unknown): OmniFocusExport {
  const { format, version } = (value ?? {}) as Record<string, unknown>;
  if (format !== 'salamifocus.omnifocus-export') throw new ExportProblem('This is not an OmniFocus export made by export.js.');
  if (version !== 1) throw new ExportProblem(`This OmniFocus export is version ${String(version)}, and only version 1 can be imported.`);
  const read = wholeExport(value, '');
  checkReferences(read);
  return read;
}

function checkReferences({ folders, projects, tags, tasks, ...roots }: OmniFocusExport): void {
  const ids = (items: { id: string }[]) => new Set(items.map((item) => item.id));
  const [folderIds, tagIds, taskIds] = [ids(folders), ids(tags), ids(tasks)];
  const inFolders = new Set([...folderIds, ...ids(projects)]);
  const check = (what: string, known: Set<string>, referred: string[]) => {
    const missing = referred.find((id) => !known.has(id));
    if (missing !== undefined) throw new ExportProblem(`This OmniFocus export cannot be read: it refers to a ${what} that is not in it: ${missing}.`);
  };
  check('folder', folderIds, roots.rootFolderIds);
  check('folder or project', inFolders, folders.flatMap((f) => f.childIds));
  check('tag', tagIds, [...roots.rootTagIds, ...tags.flatMap((t) => t.childIds), ...tasks.flatMap((t) => t.tagIds)]);
  check('task', taskIds, [...roots.inboxIds, ...projects.map((p) => p.rootTaskId), ...tasks.flatMap((t) => t.childIds)]);
}
