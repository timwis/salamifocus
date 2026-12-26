import { nameBasedId, nameProblem, normaliseNote, positionBetween, ProjectKind, ProjectStatus, tagPathSeparator } from '@salamifocus/domain';
import type { ImportOmniFocusArgs } from '../application/import.ts';
import { ExportProblem, type ExportedProject, type ExportedTask, type OmniFocusExport } from './omnifocus-export.ts';
import type { ImportReport, LossKind } from './report.ts';

/** What was done or decided against in OmniFocus, itself or with something it is in, is not remaining work. */
type Fate = 'remaining' | 'completed' | 'dropped';

const fateOf = (task: ExportedTask): Fate => (task.effectiveCompletedDate !== null ? 'completed' : task.effectiveDropDate !== null ? 'dropped' : 'remaining');

/** Ids are worked out from OmniFocus's own, so importing the same database again gives every item the id it had before. */
const idFor = (kind: 'folder' | 'project' | 'tag' | 'task' | 'task_tag', sourceId: string) => nameBasedId(`omnifocus:${kind}:${sourceId}`);

const untitled = 'Untitled';

/** Successive places for siblings. */
function places(): () => string {
  let last: string | null = null;
  return () => (last = positionBetween(last, null));
}

/** Where a task goes. The Inbox has no project, and its top-level tasks no order of their own. */
interface Destination {
  projectId: string | null;
  parentId: string | null;
  /** The names of what it is in, from the top level down. */
  above: string[];
  /** What it is in, when that has been left out. */
  leftOutWith: Exclude<Fate, 'remaining'> | null;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

export interface ImportPlan {
  records: ImportOmniFocusArgs;
  report: ImportReport;
}

/** Works out the records an export becomes, and a report of what became of everything in it. */
export async function planImport(exported: OmniFocusExport): Promise<ImportPlan> {
  const records: ImportOmniFocusArgs = { folders: [], projects: [], tags: [], tasks: [] };
  const report: ImportReport = {
    source: { document: exported.source.document, exportedAt: exported.exportedAt, timeZone: exported.source.timeZone },
    imported: { folders: 0, projects: 0, singleActionLists: 0, tags: 0, tasks: 0, inboxTasks: 0 },
    completed: { folders: 0, projects: 0, singleActionLists: 0, tasks: 0, tags: 0 },
    dropped: { folders: 0, projects: 0, singleActionLists: 0, tasks: 0, tags: 0 },
    losses: [],
    limitations: [
      ...exported.limitations,
      'When folders, projects and tags were added, and when anything was last changed, is not kept.',
      `Defer and due dates were read in ${exported.source.timeZone}. Each is now a fixed moment, so it shows as a different time in another time zone.`,
    ],
  };
  const lose = (kind: LossKind, path: string[], detail: string | null = null) => report.losses.push({ kind, path, detail });
  const nameOf = (name: string, above: string[]): string => {
    if (nameProblem(name) === null) return name.trim();
    lose('noName', [...above, untitled]);
    return untitled;
  };
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: exported.source.timeZone, dateStyle: 'medium', timeStyle: 'short' });
  const folders = new Map(exported.folders.map((f) => [f.id, f]));
  const projects = new Map(exported.projects.map((p) => [p.id, p]));
  const tags = new Map(exported.tags.map((t) => [t.id, t]));
  const tasks = new Map(exported.tasks.map((t) => [t.id, t]));

  // Everything in the export is reached exactly once, or something would be lost or doubled without a word.
  const reached = new Set<object>();
  const reach = <T extends { name: string }>(item: T): T => {
    if (reached.has(item)) throw new ExportProblem(`This OmniFocus export cannot be read: “${item.name}” is in two places at once.`);
    reached.add(item);
    return item;
  };
  const checkReached = (items: { name: string }[]) => {
    const stray = items.find((item) => !reached.has(item));
    if (stray) throw new ExportProblem(`This OmniFocus export cannot be read: it does not say where “${stray.name}” is.`);
  };

  const tagPaths = new Map<string, string[]>();
  /** How many of the imported tasks have each tag. */
  const tagUses = new Map<string, number>();

  function findTags(ids: string[], above: string[]): void {
    for (const id of ids) {
      const tag = reach(tags.get(id)!);
      tagPaths.set(id, [...above, tag.name.trim() || untitled]);
      findTags(tag.childIds, tagPaths.get(id)!);
    }
  }

  /** Whether a tag is worth having: not dropped, or on an imported task, or above a tag that is either. */
  const isTagNeeded = (id: string): boolean => {
    const tag = tags.get(id)!;
    return tag.status !== 'Dropped' || tagUses.has(id) || tag.childIds.some(isTagNeeded);
  };

  async function addTags(ids: string[], parentId: string | null, above: string[]): Promise<void> {
    const place = places();
    for (const id of ids) {
      const tag = tags.get(id)!;
      if (!isTagNeeded(id)) {
        report.dropped.tags++;
        await addTags(tag.childIds, null, above);
        continue;
      }
      const tagId = await idFor('tag', id);
      const name = nameOf(tag.name, above);
      const path = [...above, name];
      records.tags.push({ tagId, name, parentId, position: place() });
      report.imported.tags++;
      if (tag.status !== 'Active') lose(tag.status === 'OnHold' ? 'tagOnHold' : 'tagDropped', path, counted(tagUses.get(id) ?? 0, 'task'));
      await addTags(tag.childIds, tagId, path);
    }
  }

  /** What a task, or a project by its root task, has that neither can have here. */
  function reportUnkept(task: ExportedTask, path: string[]): void {
    const { repetitionRule: rule } = task;
    if (rule) lose('repeat', path, `${rule.ruleString} (${rule.scheduleType ?? 'unscheduled'}, by ${rule.anchorDateKey ?? 'no date'})`);
    if (task.attachments.length) lose('attachments', path, task.attachments.map((a) => a.name ?? 'unnamed').join(', '));
    if (task.linkedFileURLs.length) lose('links', path, task.linkedFileURLs.join(', '));
    if (task.plannedDate) lose('plannedDate', path, day.format(new Date(task.plannedDate)));
    if (task.estimatedMinutes !== null) lose('estimate', path, counted(task.estimatedMinutes, 'minute'));
  }

  async function addTasks(ids: string[], { projectId, parentId, above, leftOutWith }: Destination): Promise<void> {
    const place = places();
    for (const id of ids) {
      const task = reach(tasks.get(id)!);
      const own = fateOf(task);
      const fate = own === 'remaining' ? (leftOutWith ?? own) : own;
      if (fate !== 'remaining') {
        report[fate].tasks++;
        await addTasks(task.childIds, { projectId: null, parentId: null, above, leftOutWith: fate });
        continue;
      }
      const taskId = await idFor('task', id);
      const title = nameOf(task.name, above);
      const path = [...above, title];
      records.tasks.push({
        taskId,
        projectId,
        parentId,
        title,
        note: task.note,
        position: projectId === null && parentId === null ? null : place(),
        createdAt: task.added ?? exported.exportedAt,
        deferUntil: task.deferDate,
        dueAt: task.dueDate,
        flagged: task.flagged,
        tags: await Promise.all([...new Set(task.tagIds)].map(async (tagId) => ({ taskTagId: await idFor('task_tag', `${id}:${tagId}`), tagId: await idFor('tag', tagId) }))),
      });
      for (const tagId of new Set(task.tagIds)) tagUses.set(tagId, (tagUses.get(tagId) ?? 0) + 1);
      report.imported.tasks++;
      if (projectId === null) report.imported.inboxTasks++;
      else if (task.tagIds.length === 0) lose('untagged', path);
      reportUnkept(task, path);
      if (task.childIds.length && task.sequential) lose('sequential', path);
      if (task.childIds.length && task.completedByChildren) lose('completesItself', path);
      if (task.effectiveFlagged && !task.flagged) lose('inheritedFlag', path);
      if (task.added === null) lose('noAddedDate', path);
      if (projectId === null && task.assignedContainerId !== null) {
        const container = projects.get(task.assignedContainerId) ?? tasks.get(task.assignedContainerId);
        lose('assigned', path, container?.name ?? null);
      }
      await addTasks(task.childIds, { projectId, parentId: taskId, above: path, leftOutWith: null });
    }
  }

  async function addProject(project: ExportedProject, folderId: string | null, above: string[], place: () => string, inDroppedFolder: boolean): Promise<void> {
    const root = reach(tasks.get(reach(project).rootTaskId)!);
    const own = project.status === 'Done' ? 'completed' : project.status === 'Dropped' ? 'dropped' : fateOf(root);
    const fate = own === 'remaining' && inDroppedFolder ? 'dropped' : own;
    const count = project.singleActionList ? 'singleActionLists' : 'projects';
    if (fate !== 'remaining') {
      report[fate][count]++;
      await addTasks(root.childIds, { projectId: null, parentId: null, above, leftOutWith: fate });
      return;
    }
    const projectId = await idFor('project', project.id);
    const name = nameOf(project.name, above);
    const path = [...above, name];
    records.projects.push({
      projectId,
      name,
      kind: project.singleActionList ? ProjectKind.singleActions : ProjectKind.project,
      status: project.status === 'OnHold' ? ProjectStatus.paused : ProjectStatus.active,
      folderId,
      position: place(),
      deferUntil: root.deferDate,
      dueAt: root.dueDate,
    });
    report.imported[count]++;
    reportUnkept(root, path);
    if (project.sequential) lose('sequential', path);
    // A single-action list is never completed, here or there.
    if (root.completedByChildren && !project.singleActionList) lose('completesItself', path);
    if (normaliseNote(root.note)) lose('projectNote', path, root.note);
    if (root.tagIds.length) lose('projectTags', path, root.tagIds.map((id) => tagPaths.get(id)!.join(tagPathSeparator)).join(', '));
    if (root.flagged) lose('projectFlag', path);
    await addTasks(root.childIds, { projectId, parentId: null, above: path, leftOutWith: null });
  }

  async function addFolder(id: string, parentId: string | null, above: string[], place: () => string, inDroppedFolder: boolean): Promise<void> {
    const folder = reach(folders.get(id)!);
    const dropped = inDroppedFolder || folder.status === 'Dropped';
    const folderId = dropped ? null : await idFor('folder', id);
    let path = above;
    if (folderId === null) report.dropped.folders++;
    else {
      const name = nameOf(folder.name, above);
      path = [...above, name];
      records.folders.push({ folderId, name, parentId, position: place() });
      report.imported.folders++;
    }
    const placeInside = places();
    for (const childId of folder.childIds) {
      if (folders.has(childId)) await addFolder(childId, folderId, path, placeInside, dropped);
      else await addProject(projects.get(childId)!, folderId, path, placeInside, dropped);
    }
  }

  findTags(exported.rootTagIds, []);
  checkReached(exported.tags);
  const place = places();
  for (const id of exported.rootFolderIds) await addFolder(id, null, [], place, false);
  // The export does not say where projects outside any folder come among the folders.
  for (const project of exported.projects) if (project.parentFolderId === null) await addProject(project, null, [], place, false);
  await addTasks(exported.inboxIds, { projectId: null, parentId: null, above: ['Inbox'], leftOutWith: null });
  checkReached([...exported.folders, ...exported.projects, ...exported.tasks]);
  // Last, as which dropped tags are still needed depends on the tasks imported.
  await addTags(exported.rootTagIds, null, []);
  return { records, report };
}
