import { tagPathSeparator } from '@salamifocus/domain';

/** The ways an imported item can differ from what it was in OmniFocus, in the order they are reported. */
const headings = {
  noName: 'Had no name; called “Untitled” here',
  repeat: 'Repeats in OmniFocus; imported once, without repeating',
  sequential: 'Sequential in OmniFocus; here the tasks in it can be done in any order',
  tagOnHold: 'Tag on hold in OmniFocus, which kept its tasks unavailable; here they can be available',
  tagDropped: 'Tag dropped in OmniFocus; an ordinary tag here',
  attachments: 'Has attachments, which were not imported',
  links: 'Has links to files, which were not imported',
  projectNote: 'Project with a note, which projects cannot have here',
  projectTags: 'Project with tags, which projects cannot have here',
  projectFlag: 'Flagged project, which projects cannot be here',
  inheritedFlag: 'Flagged in OmniFocus only by what it is in; not flagged here',
  plannedDate: 'Has a planned date, which was not imported',
  estimate: 'Has an estimated duration, which was not imported',
  completesItself: 'Completed in OmniFocus with the last task in it; has to be completed itself here',
  assigned: 'In the OmniFocus Inbox but already given a project or parent, which was not imported',
  noAddedDate: 'Had no added date; given the date of the export',
  untagged: 'In a project but without a tag, so also shown in the Inbox',
} as const;

export type LossKind = keyof typeof headings;

/** Something about one item that was not kept, or that works differently here. */
export interface Loss {
  kind: LossKind;
  /** The names of what the item is in, from the top level down, then its own. */
  path: string[];
  /** What was lost, where the kind does not say it all. */
  detail: string | null;
}

/** How much there was of each kind of thing. */
export interface Counts {
  folders: number;
  projects: number;
  singleActionLists: number;
  tasks: number;
}

/** What became of everything in an OmniFocus export. */
export interface ImportReport {
  source: { document: string; exportedAt: string; timeZone: string };
  /** `inboxTasks` are those of its tasks that came from the OmniFocus Inbox. */
  imported: Counts & { tags: number; inboxTasks: number };
  /** Left out, as only remaining work is imported. */
  completed: Counts;
  dropped: Counts;
  losses: Loss[];
  /** What is not kept for any item. */
  limitations: string[];
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function countLines({ folders, projects, singleActionLists, tasks }: Counts): string[] {
  return [
    ...(folders ? [plural(folders, 'folder')] : []),
    ...(projects ? [plural(projects, 'project')] : []),
    ...(singleActionLists ? [plural(singleActionLists, 'single-action list')] : []),
    ...(tasks ? [plural(tasks, 'task')] : []),
  ];
}

function lossLine({ path, detail }: Loss): string {
  const place = path.join(tagPathSeparator);
  if (detail === null) return place;
  return detail.includes('\n') ? [`${place}:`, ...detail.trimEnd().split('\n').map((line) => `    ${line}`)].join('\n') : `${place}: ${detail}`;
}

/** The report as text to read in a terminal. */
export function describeReport({ source, imported, completed, dropped, losses, limitations }: ImportReport): string {
  const importedLines = [...countLines(imported), ...(imported.tags ? [plural(imported.tags, 'tag')] : [])];
  if (imported.inboxTasks) importedLines.push(`${imported.inboxTasks} of the tasks from the OmniFocus Inbox`);
  const section = (title: string, lines: string[]) => (lines.length ? [`${title}\n${lines.map((line) => `  ${line}`).join('\n')}`] : []);
  return [
    `Imported from the OmniFocus document “${source.document}”, exported at ${source.exportedAt}.`,
    ...section('Imported', importedLines),
    ...section('Left out, as completed', countLines(completed)),
    ...section('Left out, as dropped', countLines(dropped)),
    ...(Object.keys(headings) as LossKind[]).flatMap((kind) => {
      const lines = losses.filter((loss) => loss.kind === kind).map(lossLine);
      return section(`${headings[kind]} (${lines.length})`, lines);
    }),
    ...section('True of the whole import', limitations),
  ].join('\n\n');
}
