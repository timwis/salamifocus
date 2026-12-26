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

/** The report as text to read in a terminal. */
export function describeReport({ source, imported, completed, dropped }: ImportReport): string {
  const importedLines = [...countLines(imported), ...(imported.tags ? [plural(imported.tags, 'tag')] : [])];
  if (imported.inboxTasks) importedLines.push(`${imported.inboxTasks} of the tasks in the Inbox`);
  const section = (title: string, lines: string[]) => (lines.length ? [`${title}\n${lines.map((line) => `  ${line}`).join('\n')}`] : []);
  return [
    `Imported from the OmniFocus document “${source.document}”, exported at ${source.exportedAt}.`,
    ...section('Imported', importedLines),
    ...section('Left out, as completed', countLines(completed)),
    ...section('Left out, as dropped', countLines(dropped)),
  ].join('\n\n');
}
