import { createHash } from 'node:crypto';
import { operationMetadata, OperationName, peopleTagColumn, scopeFolderColumn, settingsId, type FolderScope, type RepeatMode } from '@salamifocus/domain';
import { password, serverUrl } from './env.ts';

/**
 * Another signed-in client, such as the phone, talking to the real app server
 * exactly as a PowerSync upload queue does.
 */
export class SimulatedDevice {
  private readonly token: string;

  private constructor(token: string) {
    this.token = token;
  }

  static async signIn(client = 'android-simulated'): Promise<SimulatedDevice> {
    const response = await fetch(`${serverUrl}/api/auth/sign-in`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password, client }),
    });
    if (!response.ok) throw new Error(`Sign-in failed: ${response.status}`);
    return new SimulatedDevice(((await response.json()) as { token: string }).token);
  }

  async capture(text: string): Promise<{ taskId: string }> {
    const taskId = crypto.randomUUID();
    const metadata = operationMetadata(OperationName.captureText);
    const capturedAt = new Date().toISOString();
    await this.upload([
      { op: 'PUT', table: 'tasks', id: taskId, data: { title: text.trim(), created_at: capturedAt }, metadata },
      { op: 'PUT', table: 'captures', id: crypto.randomUUID(), data: { task_id: taskId, text, captured_at: capturedAt }, metadata },
    ]);
    return { taskId };
  }

  /** A capture whose words are in a recording, which stays on the phone until uploadRecording. */
  async captureVoice(title: string): Promise<{ taskId: string; captureId: string }> {
    const taskId = crypto.randomUUID();
    const captureId = crypto.randomUUID();
    const metadata = operationMetadata(OperationName.captureVoice);
    const capturedAt = new Date().toISOString();
    await this.upload([
      { op: 'PUT', table: 'tasks', id: taskId, data: { title, created_at: capturedAt }, metadata },
      { op: 'PUT', table: 'captures', id: captureId, data: { task_id: taskId, recording_type: 'audio/aac', captured_at: capturedAt }, metadata },
    ]);
    return { taskId, captureId };
  }

  /** Uploads a voice capture's recording as the phone does: in pieces, then finished with its size and SHA-256. */
  async uploadRecording(captureId: string, audio: Uint8Array, pieces = 2): Promise<void> {
    const url = `${serverUrl}/api/recordings/${captureId}/upload`;
    const headers = { authorization: `Bearer ${this.token}` };
    const size = Math.ceil(audio.byteLength / pieces);
    for (let offset = 0; offset < audio.byteLength; offset += size) {
      const response = await fetch(url, {
        method: 'PATCH',
        headers: { ...headers, 'upload-offset': String(offset), 'content-type': 'application/offset+octet-stream' },
        body: audio.slice(offset, offset + size),
      });
      if (!response.ok) throw new Error(`Appending to the recording failed: ${response.status}`);
    }
    const sha256 = createHash('sha256').update(audio).digest('hex');
    const finished = await fetch(`${url}/complete`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ size: audio.byteLength, sha256 }),
    });
    if (!finished.ok) throw new Error(`Finishing the recording failed: ${finished.status} ${await finished.text()}`);
  }

  /** Renames a task, perhaps while offline: `at` is when, if not now. */
  async rename(taskId: string, title: string, at = new Date()): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'tasks', id: taskId, data: { title }, metadata: operationMetadata(OperationName.renameTask, crypto.randomUUID(), at) },
    ]);
  }

  async createFolder(name: string, options: { parentId?: string; position?: string } = {}): Promise<{ folderId: string }> {
    const folderId = crypto.randomUUID();
    await this.upload([
      {
        op: 'PUT',
        table: 'folders',
        id: folderId,
        data: { name, parent_id: options.parentId ?? null, position: options.position ?? 'a0' },
        metadata: operationMetadata(OperationName.createFolder),
      },
    ]);
    return { folderId };
  }

  async createProject(
    name: string,
    options: { folderId?: string; position?: string; kind?: 'project' | 'single_actions' } = {},
  ): Promise<{ projectId: string }> {
    const projectId = crypto.randomUUID();
    await this.upload([
      {
        op: 'PUT',
        table: 'projects',
        id: projectId,
        data: { name, kind: options.kind ?? 'project', folder_id: options.folderId ?? null, position: options.position ?? 'a0' },
        metadata: operationMetadata(OperationName.createProject),
      },
    ]);
    return { projectId };
  }

  async dropProject(projectId: string): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'projects', id: projectId, data: { dropped_at: new Date().toISOString() }, metadata: operationMetadata(OperationName.dropProject) },
    ]);
  }

  /** Completes a project with no tasks in it. */
  async completeProject(projectId: string): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'projects', id: projectId, data: { completed_at: new Date().toISOString() }, metadata: operationMetadata(OperationName.completeProject) },
    ]);
  }

  /** Deletes a project with no tasks in it. */
  async deleteProject(projectId: string): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'projects', id: projectId, data: { deleted_at: new Date().toISOString() }, metadata: operationMetadata(OperationName.deleteProject) },
    ]);
  }

  async createTask(projectId: string, title: string, position = 'a0', parentId: string | null = null): Promise<{ taskId: string }> {
    const taskId = crypto.randomUUID();
    await this.upload([
      {
        op: 'PUT',
        table: 'tasks',
        id: taskId,
        data: { title, project_id: projectId, parent_id: parentId, position, created_at: new Date().toISOString() },
        metadata: operationMetadata(OperationName.createTask),
      },
    ]);
    return { taskId };
  }

  /** Completes a task with nothing unfinished beneath it. */
  async complete(taskId: string, completedAt = new Date().toISOString()): Promise<void> {
    await this.upload([
      {
        op: 'PATCH',
        table: 'tasks',
        id: taskId,
        data: { completed_at: completedAt },
        metadata: operationMetadata(OperationName.completeTask),
      },
    ]);
  }

  /** Deletes a task with nothing beneath it. One that repeats does not come back, as it would if completed. */
  async deleteTask(taskId: string): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'tasks', id: taskId, data: { deleted_at: new Date().toISOString() }, metadata: operationMetadata(OperationName.deleteTask) },
    ]);
  }

  /** Moves a task (with no tasks beneath it) to the end of another project. */
  async move(taskId: string, projectId: string): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'tasks', id: taskId, data: { project_id: projectId, parent_id: null }, metadata: operationMetadata(OperationName.moveTask) },
    ]);
  }

  async defer(taskId: string, deferUntil: string | null): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'tasks', id: taskId, data: { defer_until: deferUntil }, metadata: operationMetadata(OperationName.deferTask) },
    ]);
  }

  async setDue(taskId: string, dueAt: string | null): Promise<void> {
    await this.upload([{ op: 'PATCH', table: 'tasks', id: taskId, data: { due_at: dueAt }, metadata: operationMetadata(OperationName.setTaskDue) }]);
  }

  /** Makes a task repeat monthly, counting its dates in a time zone. The server works out its next occurrence. */
  async repeat(taskId: string, mode: RepeatMode, timeZone = 'Europe/London'): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'tasks', id: taskId, data: { repeat_mode: mode, repeat_time_zone: timeZone }, metadata: operationMetadata(OperationName.setTaskRepeat) },
    ]);
  }

  async flag(taskId: string): Promise<void> {
    await this.upload([{ op: 'PATCH', table: 'tasks', id: taskId, data: { flagged: 1 }, metadata: operationMetadata(OperationName.flagTask) }]);
  }

  async createTag(name: string, options: { parentId?: string; position?: string } = {}): Promise<{ tagId: string }> {
    const tagId = crypto.randomUUID();
    await this.upload([
      {
        op: 'PUT',
        table: 'tags',
        id: tagId,
        data: { name, parent_id: options.parentId ?? null, position: options.position ?? 'a0' },
        metadata: operationMetadata(OperationName.createTag),
      },
    ]);
    return { tagId };
  }

  async tagTask(taskId: string, tagId: string): Promise<void> {
    await this.upload([
      {
        op: 'PUT',
        table: 'task_tags',
        id: crypto.randomUUID(),
        data: { task_id: taskId, tag_id: tagId },
        metadata: operationMetadata(OperationName.tagTask),
      },
    ]);
  }

  /** Chooses the folder an Actionable perspective shows. */
  async designateFolder(scope: FolderScope, folderId: string | null): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'settings', id: settingsId, data: { [scopeFolderColumn[scope]]: folderId }, metadata: operationMetadata(OperationName.designateFolder) },
    ]);
  }

  /** Chooses the People tag, whose descendants Agendas groups by. */
  async designatePeopleTag(tagId: string | null): Promise<void> {
    await this.upload([
      { op: 'PATCH', table: 'settings', id: settingsId, data: { [peopleTagColumn]: tagId }, metadata: operationMetadata(OperationName.designatePeopleTag) },
    ]);
  }

  private async upload(entries: unknown[]): Promise<void> {
    const response = await fetch(`${serverUrl}/api/sync/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}` },
      body: JSON.stringify({ entries }),
    });
    const body = (await response.json()) as { results: { outcome: string }[] };
    if (!response.ok || body.results.some((r) => r.outcome !== 'applied')) {
      throw new Error(`Upload was not applied: ${JSON.stringify(body)}`);
    }
  }
}
