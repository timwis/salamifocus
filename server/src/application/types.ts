import type { ActionableSidebar, Actor, ChangeView, FolderScope, ProjectStatus, RepeatMode, TagNode, Unavailable } from '@salamifocus/domain';

import type { Row } from './mutations.ts';

export type { Actor, ChangeView, Conflict, HistoryEntry } from '@salamifocus/domain';

export interface OperationRequest {
  opId: string;
  name: string;
  args: unknown;
  actor: Actor;
  sessionId?: string | null;
  /** The kind of client the operation came through, for example "android". */
  source?: string | null;
  /** When it was performed, on the client's clock. An edit made offline is only received later. */
  performedAt?: string | null;
  /**
   * What the device's copy held for each item it changed, by id, before it did. Overwriting an edit made elsewhere
   * that this shows it had not seen raises a conflict. Left out, nothing is checked.
   */
  seen?: Readonly<Record<string, Row>>;
  /**
   * Given for something a device has already shown the user as done, with what it changed. Refusing it takes that back
   * without anyone having waited for the answer, so a refusal raises a conflict. Left out, the caller acts on the
   * result itself.
   */
  attempted?: ChangeView[];
  /** The raw submission to keep alongside the outcome. Defaults to `args`. */
  submitted?: unknown;
  /** Set by an adapter that already knows the submission cannot be applied. */
  invalid?: { code: string; reason: string };
}

export type OperationResult =
  | { opId: string; outcome: 'applied'; duplicate: boolean }
  | { opId: string; outcome: 'rejected'; code: string; reason: string; duplicate: boolean };

export interface InboxEntry {
  id: string;
  title: string;
  createdAt: string;
  completedAt: string | null;
  /** When it was dropped, itself or with something it is in, or null. */
  droppedAt: string | null;
}

export interface TaskView {
  id: string;
  title: string;
  note: string;
  createdAt: string;
  projectId: string | null;
  /** The task this one is a prerequisite of. */
  parentId: string | null;
  completedAt: string | null;
  /** When it was dropped, itself or with something it is in, or null. */
  droppedAt: string | null;
  /** When the task itself is deferred until, or null. Tasks it is beneath can defer it too (see `unavailable`). */
  deferUntil: string | null;
  /** The task's own due date, or null. It never changes availability. */
  dueAt: string | null;
  /** The earliest due date among the task, the unfinished tasks it is beneath and its project. */
  dueBy: string | null;
  /** Whether the user intends to do it now. Its own only: never inherited from the tasks it is beneath or its project. */
  flagged: boolean;
  /** Why the task cannot be worked on now; empty when it is available. */
  unavailable: Unavailable[];
  /** How it repeats each month, or null when it does not. */
  repeat: { mode: RepeatMode; timeZone: string; day: number | null } | null;
  /** In sidebar order, each with its full path. */
  tags: TagView[];
  /** What was typed, or for a voice capture the type of its recording. */
  capture: CaptureView | null;
}

export interface CaptureView {
  id: string;
  taskId: string;
  text: string | null;
  recordingType: string | null;
  capturedAt: string;
  /** A voice capture's recording, once the server holds all of it; null while it is still on the phone. */
  recording: RecordingView | null;
  /** What a voice capture's recording was heard to say, or why that failed; null until either is known. */
  transcription: TranscriptionView | null;
}

/** Either a transcript (empty when nothing was heard) or, until there is one, why transcribing failed. */
export interface TranscriptionView {
  text: string | null;
  transcribedAt: string | null;
  failure: string | null;
  failedAt: string | null;
}

/** A voice capture whose recording has arrived but has no transcript yet. */
export interface UntranscribedRecording {
  captureId: string;
  recordingType: string;
  /** Whether transcribing it has already failed. */
  failed: boolean;
}

export interface RecordingView {
  size: number;
  sha256: string;
  receivedAt: string;
}

export interface TagView {
  id: string;
  name: string;
  path: string[];
}

export interface TagOutline {
  tag: TagView;
  tasks: { id: string; title: string; note: string; projectId: string | null; completedAt: string | null; droppedAt: string | null; deferUntil: string | null; dueAt: string | null; dueBy: string | null; flagged: boolean; tagIds: string[]; unavailable: Unavailable[] }[];
}

/** A task in the Flagged perspective, with the project it is in. */
export interface FlaggedTask {
  id: string;
  title: string;
  note: string;
  projectId: string | null;
  projectName: string | null;
  completedAt: string | null;
  droppedAt: string | null;
  deferUntil: string | null;
  dueAt: string | null;
  dueBy: string | null;
  tagIds: string[];
  unavailable: Unavailable[];
}

/** A task in the Forecast perspective, with the project it is in. */
export interface ForecastTask extends Omit<FlaggedTask, 'completedAt' | 'droppedAt'> {
  flagged: boolean;
  /** The latest defer date among the task, the unfinished tasks it is beneath and its project, which placed it under Deferred. */
  deferredUntil: string | null;
}

/** A Forecast heading: Past, Today, one of the next days, or Future. */
export interface ForecastSectionView {
  /** `past`, `today`, `future`, or the day's date (YYYY-MM-DD). */
  id: string;
  day: string | null;
  due: ForecastTask[];
  deferred: ForecastTask[];
}

export interface Settings {
  /** The folder each Actionable perspective shows, or null when none is designated. */
  folders: Record<FolderScope, string | null>;
  /** The tag whose descendants are people, for Agendas, or null when none is designated. */
  peopleTagId: string | null;
}

export interface AgendasOutline {
  peopleTagId: string | null;
  /** The people with tasks shown (and the selected one), with the groups above them, as a tree below the People tag. */
  sidebar: TagNode[];
  /** One per person in sidebar order; each tag's path starts below the People tag. */
  groups: TagOutline[];
}

export interface ActionableOutline {
  folderId: string | null;
  sidebar: ActionableSidebar;
  /** By tag in sidebar order, then the untagged group (`tag` null); each group's tasks oldest first. */
  groups: {
    tag: TagView | null;
    tasks: { id: string; title: string; note: string; projectId: string; deferUntil: string | null; dueAt: string | null; dueBy: string | null; tagIds: string[] }[];
  }[];
}

export interface ProjectOutline {
  /** The project's own defer and due dates; which its tasks inherit. */
  project: { id: string; name: string; kind: string; status: ProjectStatus; deferUntil: string | null; dueAt: string | null };
  /** In outline order, each followed by its children. `parentId` is the task it is shown beneath (null at the top level). */
  tasks: { id: string; title: string; note: string; parentId: string | null; depth: number; completedAt: string | null; droppedAt: string | null; deferUntil: string | null; dueAt: string | null; dueBy: string | null; flagged: boolean; unavailable: Unavailable[] }[];
}

export interface OperationRecord {
  opId: string;
  operation: string;
  actor: Actor;
  source: string | null;
  outcome: 'applied' | 'rejected';
  rejectionCode: string | null;
  rejectionReason: string | null;
  submitted: unknown;
  deliveries: number;
  recordedAt: string;
}
