import {
  column,
  PowerSyncDatabase,
  Schema,
  SyncStreamConnectionMethod,
  Table,
  type AbstractPowerSyncDatabase,
  type PowerSyncBackendConnector,
  type PowerSyncCredentials,
} from '@powersync/web';
import { sessionExpired, sessionToken } from './session.ts';

// Rows carry their operation in _metadata, so the server can attribute changes.
// Updates also send the whole row as it was before them, which tells the server
// what this device had not seen when it made them (see docs/adr/0008).
const synced = { trackMetadata: true, trackPrevious: true, ignoreEmptyUpdates: true };

export const schema = new Schema({
  tasks: new Table(
    {
      title: column.text,
      created_at: column.text,
      project_id: column.text,
      parent_id: column.text,
      position: column.text,
      note: column.text,
      completed_at: column.text,
      dropped_at: column.text,
      deleted_at: column.text,
      defer_until: column.text,
      due_at: column.text,
      flagged: column.integer,
      repeat_mode: column.text,
      repeat_time_zone: column.text,
      repeat_day: column.integer,
    },
    { ...synced, indexes: { parent: ['parent_id'] } },
  ),
  captures: new Table({ task_id: column.text, text: column.text, recording_type: column.text, captured_at: column.text }, synced),
  // Written by the server once a voice capture's recording has arrived whole; the id is the capture's.
  recordings: new Table({ size: column.integer, sha256: column.text, received_at: column.text }, synced),
  // Written by the server: a voice capture's original transcript, or why transcribing it has failed so far.
  transcriptions: new Table({ text: column.text, transcribed_at: column.text, failure: column.text, failed_at: column.text }, synced),
  folders: new Table({ name: column.text, parent_id: column.text, position: column.text, deleted_at: column.text }, synced),
  projects: new Table(
    {
      name: column.text,
      kind: column.text,
      status: column.text,
      completed_at: column.text,
      dropped_at: column.text,
      deleted_at: column.text,
      folder_id: column.text,
      position: column.text,
      defer_until: column.text,
      due_at: column.text,
    },
    synced,
  ),
  tags: new Table({ name: column.text, parent_id: column.text, position: column.text, deleted_at: column.text }, synced),
  // Indexed by task, since the Inbox checks each task for a tag.
  task_tags: new Table({ task_id: column.text, tag_id: column.text }, { ...synced, indexes: { task: ['task_id'] } }),
  // A single row (settingsId), created by the server.
  settings: new Table({ personal_folder_id: column.text, work_folder_id: column.text, people_tag_id: column.text }, synced),
  // Raised by the server; `details` is JSON (ConflictDetails).
  conflicts: new Table({ kind: column.text, entity: column.text, entity_id: column.text, details: column.text, raised_at: column.text, resolved_at: column.text }, synced),
});

export const db = new PowerSyncDatabase({
  schema,
  database: { dbFilename: 'salamifocus.db' },
});

class Connector implements PowerSyncBackendConnector {
  async fetchCredentials(): Promise<PowerSyncCredentials | null> {
    const response = await authorisedFetch('/api/sync/token', { method: 'POST' });
    const { token } = (await response.json()) as { token: string };
    return { endpoint: new URL('/powersync', location.origin).toString(), token };
  }

  // Sends one local transaction at a time, in order. Throwing leaves it at the
  // head of the queue to be retried, so only faults throw; refusals come back
  // as 200 and are reverted by the next sync.
  async uploadData(database: AbstractPowerSyncDatabase): Promise<void> {
    const transaction = await database.getNextCrudTransaction();
    if (!transaction) return;
    const entries = transaction.crud.map((entry) => ({
      op: entry.op,
      table: entry.table,
      id: entry.id,
      data: entry.opData ?? null,
      old: entry.previousValues ?? null,
      metadata: entry.metadata ?? null,
    }));
    await authorisedFetch('/api/sync/upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entries }),
    });
    await transaction.complete();
  }
}

export async function authorisedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = sessionToken();
  if (!token) throw new Error('Not signed in.');
  const response = await fetch(path, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  if (response.status === 401) {
    sessionExpired();
    throw new Error('The session has ended.');
  }
  if (!response.ok) throw new Error(`${path} failed with ${response.status}.`);
  return response;
}

export function connect(): Promise<void> {
  // The server proxies sync over HTTP; WebSockets would not pass through it.
  return db.connect(new Connector(), { connectionMethod: SyncStreamConnectionMethod.HTTP });
}
