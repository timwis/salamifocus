import { isOpenProject, ProjectKind, projectShownUnder, ProjectStatus, type OrganisationNode, type Visibility } from '@salamifocus/domain';
import { useShowHistory } from '../history/HistoryDialog.tsx';
import { finishProject, removeFolder, removeProject } from '../lifecycle.ts';
import { historyAction, TreeSidebar, type NewItemKind, type SidebarAction } from '../sidebar/TreeSidebar.tsx';
import { createFolder, createProject, dropProject, moveFolder, moveProject, pauseProject, renameFolder, renameProject, reopenProject, resumeProject } from '../writes.ts';

const newKinds: NewItemKind[] = [
  { kind: ProjectKind.project, key: 'N', button: 'Project', name: 'project' },
  { kind: ProjectKind.singleActions, key: 'S', button: 'List', name: 'single-action list' },
  { kind: 'folder', key: 'F', button: 'Folder', name: 'folder' },
];

const isFolder = (node: OrganisationNode) => node.type === 'folder';
const isPaused = (node: OrganisationNode) => node.type === 'project' && node.status === ProjectStatus.paused;
const isDropped = (node: OrganisationNode) => node.type === 'project' && node.status === ProjectStatus.dropped;
const isCompleted = (node: OrganisationNode) => node.type === 'project' && node.status === ProjectStatus.completed;

const badges: Partial<Record<ProjectStatus, string>> = {
  [ProjectStatus.paused]: 'Paused',
  [ProjectStatus.dropped]: 'Dropped',
  [ProjectStatus.completed]: 'Completed',
};

const actions: SidebarAction<OrganisationNode>[] = [
  {
    key: 'P',
    label: (node) => (node.type === 'folder' || !isOpenProject(node.status) ? null : isPaused(node) ? 'Resume' : 'Pause'),
    run: (node) => (isPaused(node) ? resumeProject(node.id) : pauseProject(node.id)),
  },
  {
    key: 'E',
    label: (node) => (node.type === 'folder' || node.kind === ProjectKind.singleActions || isDropped(node) ? null : isCompleted(node) ? 'Reopen' : 'Complete'),
    run: (node) => (isCompleted(node) ? reopenProject(node.id) : finishProject(node)),
  },
  {
    key: 'D',
    label: (node) => (node.type === 'folder' || isCompleted(node) ? null : isDropped(node) ? 'Restore' : 'Drop'),
    run: (node) => (isDropped(node) ? reopenProject(node.id) : dropProject(node.id)),
  },
  {
    key: 'Delete',
    aliases: ['Backspace'],
    label: () => 'Delete',
    run: (node) => (node.type === 'folder' ? removeFolder(node) : removeProject(node)),
  },
];

/** Folders, projects and single-action lists. Selecting a folder selects every project inside it. */
export function Sidebar({
  tree,
  visibility,
  selection,
  onSelect,
}: {
  tree: OrganisationNode[];
  /** Completed and dropped projects are listed only under Everything. */
  visibility: Visibility;
  selection: string[];
  onSelect: (ids: string[]) => void;
}) {
  const showHistory = useShowHistory();
  return (
    <TreeSidebar<OrganisationNode>
      label="Folders and projects"
      tree={tree}
      hidden={(node) => node.type === 'project' && !projectShownUnder(visibility, node.status)}
      selection={selection}
      multiple
      onSelect={onSelect}
      kindOf={(node) => (node.type === 'folder' ? 'folder' : node.kind)}
      canContain={isFolder}
      createsInside={isFolder}
      newKinds={newKinds}
      actions={[...actions, historyAction(showHistory)]}
      badgeOf={(node) => (node.type === 'folder' ? null : (badges[node.status] ?? null))}
      hint="Press N for a new project, F for a folder, S for a single-action list."
      collapsedStorageKey="salamifocus.sidebar.collapsed"
      create={(kind, id, name, parentId, position) =>
        kind === 'folder' ? createFolder(id, name, parentId, position) : createProject(id, name, kind as ProjectKind, parentId, position)
      }
      rename={(node, name) => (node.type === 'folder' ? renameFolder(node.id, name) : renameProject(node.id, name))}
      move={(node, parentId, position) => (node.type === 'folder' ? moveFolder(node.id, parentId, position) : moveProject(node.id, parentId, position))}
    />
  );
}
