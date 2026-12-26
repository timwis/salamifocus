// Names of the logical operations a client can perform. Every local write is
// tagged with one of these and a fresh operation id, which the server uses to
// apply the change exactly once and to attribute it in history.
export const OperationName = {
  captureText: 'capture_text',
  captureVoice: 'capture_voice',
  receiveRecording: 'receive_recording',
  transcribeRecording: 'transcribe_recording',
  failTranscription: 'fail_transcription',
  renameTask: 'rename_task',
  createTask: 'create_task',
  editTaskNote: 'edit_task_note',
  completeTask: 'complete_task',
  reopenTask: 'reopen_task',
  dropTask: 'drop_task',
  skipTask: 'skip_task',
  deleteTask: 'delete_task',
  deferTask: 'defer_task',
  setTaskDue: 'set_task_due',
  flagTask: 'flag_task',
  unflagTask: 'unflag_task',
  setTaskRepeat: 'set_task_repeat',
  reorderTask: 'reorder_task',
  moveTask: 'move_task',
  nestTask: 'nest_task',
  createFolder: 'create_folder',
  renameFolder: 'rename_folder',
  moveFolder: 'move_folder',
  deleteFolder: 'delete_folder',
  createProject: 'create_project',
  renameProject: 'rename_project',
  moveProject: 'move_project',
  deferProject: 'defer_project',
  setProjectDue: 'set_project_due',
  pauseProject: 'pause_project',
  resumeProject: 'resume_project',
  completeProject: 'complete_project',
  dropProject: 'drop_project',
  reopenProject: 'reopen_project',
  deleteProject: 'delete_project',
  createTag: 'create_tag',
  renameTag: 'rename_tag',
  moveTag: 'move_tag',
  deleteTag: 'delete_tag',
  tagTask: 'tag_task',
  untagTask: 'untag_task',
  designateFolder: 'designate_folder',
  designatePeopleTag: 'designate_people_tag',
  resolveConflict: 'resolve_conflict',
  undoDeletion: 'undo_deletion',
  importOmniFocus: 'import_omnifocus',
} as const;

export type OperationName = (typeof OperationName)[keyof typeof OperationName];

export interface OperationMetadata {
  op_id: string;
  op: OperationName;
  /** When it was performed, on the device's clock. It can reach the server much later. */
  at: string;
  /** The unfinished tasks inside something dropped, which count as dropped with it, for the server to tell what else is there. */
  beneath?: string[];
}

export function operationMetadata(op: OperationName, opId: string = crypto.randomUUID(), at: Date = new Date(), beneath?: string[]): string {
  const metadata: OperationMetadata = { op_id: opId, op, at: at.toISOString(), beneath };
  return JSON.stringify(metadata);
}
