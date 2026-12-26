import { nameBasedId, positionBetween, ProjectKind, ProjectStatus } from '@salamifocus/domain';
import type { ImportOmniFocusArgs } from '../application/import.ts';
import { ExportProblem, type ExportedProject, type ExportedTask, type OmniFocusExport } from './omnifocus-export.ts';
import type { ImportReport } from './report.ts';

/** What was done or decided against in OmniFocus, itself or with something it is in, is not remaining work. */
type Fate = 'remaining' | 'completed' | 'dropped';

const fateOf = (task: ExportedTask): Fate => (task.effectiveCompletedDate !== null ? 'completed' : task.effectiveDropDate !== null ? 'dropped' : 'remaining');

/** Ids are worked out from OmniFocus's own, so importing the same database again gives every item the id it had before. */
const idFor = (kind: 'folder' | 'project' | 'tag' | 'task' | 'task_tag', sourceId: string) => nameBasedId(`omnifocus:${kind}:${sourceId}`);

/** Successive places for siblings. */
function places(): () => string {
  let last: string | null = null;
  return () => (last = positionBetween(last, null));
}

/** Where a task goes. The Inbox has no project, and its top-level tasks no order of their own. */
interface Destination {
  projectId: string | null;
  parentId: string | null;
  /** What it is in, when that has been left out. */
  leftOutWith: Exclude<Fate, 'remaining'> | null;
}

/** Works out the records an export becomes, and a report of what became of everything in it. */
export async function planImport(exported: OmniFocusExport): Promise<{ records: ImportOmniFocusArgs; report: ImportReport }> {
  const records: ImportOmniFocusArgs = { folders: [], projects: [], tags: [], tasks: [] };
  const report: ImportReport = {
    source: { document: exported.source.document, exportedAt: exported.exportedAt, timeZone: exported.source.timeZone },
    imported: { folders: 0, projects: 0, singleActionLists: 0, tags: 0, tasks: 0, inboxTasks: 0 },
    completed: { folders: 0, projects: 0, singleActionLists: 0, tasks: 0 },
    dropped: { folders: 0, projects: 0, singleActionLists: 0, tasks: 0 },
  };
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

  async function addTags(ids: string[], parentId: string | null): Promise<void> {
    const place = places();
    for (const id of ids) {
      const tag = reach(tags.get(id)!);
      const tagId = await idFor('tag', id);
      records.tags.push({ tagId, name: tag.name, parentId, position: place() });
      report.imported.tags++;
      await addTags(tag.childIds, tagId);
    }
  }

  async function addTasks(ids: string[], { projectId, parentId, leftOutWith }: Destination): Promise<void> {
    const place = places();
    for (const id of ids) {
      const task = reach(tasks.get(id)!);
      const own = fateOf(task);
      const fate = own === 'remaining' ? (leftOutWith ?? own) : own;
      if (fate !== 'remaining') {
        report[fate].tasks++;
        await addTasks(task.childIds, { projectId: null, parentId: null, leftOutWith: fate });
        continue;
      }
      const taskId = await idFor('task', id);
      records.tasks.push({
        taskId,
        projectId,
        parentId,
        title: task.name,
        note: task.note,
        position: projectId === null && parentId === null ? null : place(),
        createdAt: task.added ?? exported.exportedAt,
        deferUntil: task.deferDate,
        dueAt: task.dueDate,
        flagged: task.flagged,
        tags: await Promise.all([...new Set(task.tagIds)].map(async (tagId) => ({ taskTagId: await idFor('task_tag', `${id}:${tagId}`), tagId: await idFor('tag', tagId) }))),
      });
      report.imported.tasks++;
      if (projectId === null) report.imported.inboxTasks++;
      await addTasks(task.childIds, { projectId, parentId: taskId, leftOutWith: null });
    }
  }

  async function addProject(project: ExportedProject, folderId: string | null, place: () => string, inDroppedFolder: boolean): Promise<void> {
    const root = reach(tasks.get(reach(project).rootTaskId)!);
    const own = project.status === 'Done' ? 'completed' : project.status === 'Dropped' ? 'dropped' : fateOf(root);
    const fate = own === 'remaining' && inDroppedFolder ? 'dropped' : own;
    const count = project.singleActionList ? 'singleActionLists' : 'projects';
    if (fate !== 'remaining') {
      report[fate][count]++;
      await addTasks(root.childIds, { projectId: null, parentId: null, leftOutWith: fate });
      return;
    }
    const projectId = await idFor('project', project.id);
    records.projects.push({
      projectId,
      name: project.name,
      kind: project.singleActionList ? ProjectKind.singleActions : ProjectKind.project,
      status: project.status === 'OnHold' ? ProjectStatus.paused : ProjectStatus.active,
      folderId,
      position: place(),
      deferUntil: root.deferDate,
      dueAt: root.dueDate,
    });
    report.imported[count]++;
    await addTasks(root.childIds, { projectId, parentId: null, leftOutWith: null });
  }

  async function addFolder(id: string, parentId: string | null, place: () => string, inDroppedFolder: boolean): Promise<void> {
    const folder = reach(folders.get(id)!);
    const dropped = inDroppedFolder || folder.status === 'Dropped';
    const folderId = dropped ? null : await idFor('folder', id);
    if (folderId === null) report.dropped.folders++;
    else {
      records.folders.push({ folderId, name: folder.name, parentId, position: place() });
      report.imported.folders++;
    }
    const placeInside = places();
    for (const childId of folder.childIds) {
      if (folders.has(childId)) await addFolder(childId, folderId, placeInside, dropped);
      else await addProject(projects.get(childId)!, folderId, placeInside, dropped);
    }
  }

  await addTags(exported.rootTagIds, null);
  const place = places();
  for (const id of exported.rootFolderIds) await addFolder(id, null, place, false);
  // The export does not say where projects outside any folder come among the folders.
  for (const project of exported.projects) if (project.parentFolderId === null) await addProject(project, null, place, false);
  await addTasks(exported.inboxIds, { projectId: null, parentId: null, leftOutWith: null });

  const stray = [...exported.folders, ...exported.projects, ...exported.tags, ...exported.tasks].find((item) => !reached.has(item));
  if (stray) throw new ExportProblem(`This OmniFocus export cannot be read: it does not say where “${stray.name}” is.`);
  return { records, report };
}
