import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { OperationName } from '@salamifocus/domain';
import { tables, type Entity } from '../src/application/mutations.ts';
import { readExport } from '../src/import/omnifocus-export.ts';
import { planImport } from '../src/import/plan.ts';
import { createHarness, request, type Harness } from './harness.ts';

// Guards history: performs every operation once and compares every row in the database before and after. It fails if
// an operation changes anything without a matching change record, or if the change is missing from its item's history.
// A new operation needs an example below, or this file does not typecheck.

let h: Harness;
before(async () => {
  h = await createHarness();
});
after(() => h.close());

type Args = Record<string, unknown>;

async function given(name: OperationName, args: Args): Promise<void> {
  const result = await h.application.execute(request(name, args));
  assert.equal(result.outcome, 'applied', JSON.stringify(result));
}

async function folder(): Promise<string> {
  const folderId = crypto.randomUUID();
  await given(OperationName.createFolder, { folderId, name: 'Home', position: 'a0' });
  return folderId;
}

async function project(): Promise<string> {
  const projectId = crypto.randomUUID();
  await given(OperationName.createProject, { projectId, name: 'Redecorate', kind: 'project', position: 'a0' });
  return projectId;
}

async function tag(parentId: string | null = null): Promise<string> {
  const tagId = crypto.randomUUID();
  await given(OperationName.createTag, { tagId, name: 'Errands', parentId, position: 'a0' });
  return tagId;
}

async function task({ projectId = null, parentId = null, tagIds = [] }: { projectId?: string | null; parentId?: string | null; tagIds?: string[] } = {}): Promise<string> {
  const taskId = crypto.randomUUID();
  const tags = tagIds.map((tagId) => ({ taskTagId: crypto.randomUUID(), tagId }));
  await given(OperationName.createTask, { taskId, projectId, parentId, title: 'Buy paint', position: projectId ? 'a0' : null, tags });
  return taskId;
}

/** A repeating task with one beneath it, both tagged, so finishing it copies them all. */
async function repeatingTask(projectId: string): Promise<string> {
  const tagIds = [await tag()];
  const taskId = await task({ projectId, tagIds });
  await task({ projectId, parentId: taskId, tagIds });
  await given(OperationName.setTaskRepeat, { taskId, mode: 'after_completion', timeZone: 'Europe/London' });
  return taskId;
}

async function voiceCapture(): Promise<string> {
  const captureId = crypto.randomUUID();
  await given(OperationName.captureVoice, { taskId: crypto.randomUUID(), captureId, title: 'Voice capture', recordingType: 'audio/aac' });
  return captureId;
}

async function receivedVoiceCapture(): Promise<string> {
  const captureId = await voiceCapture();
  await given(OperationName.receiveRecording, { captureId, size: 1000, sha256: 'a'.repeat(64) });
  return captureId;
}

/** Sets up and gives the arguments for one example of each operation, reaching as many kinds of row as it can. */
const examples: Record<OperationName, () => Args | Promise<Args>> = {
  [OperationName.captureText]: () => ({ taskId: crypto.randomUUID(), captureId: crypto.randomUUID(), text: 'paint??' }),
  [OperationName.captureVoice]: () => ({ taskId: crypto.randomUUID(), captureId: crypto.randomUUID(), title: 'Voice capture', recordingType: 'audio/aac' }),
  [OperationName.receiveRecording]: async () => ({ captureId: await voiceCapture(), size: 1000, sha256: 'a'.repeat(64) }),
  [OperationName.transcribeRecording]: async () => {
    const captureId = await receivedVoiceCapture();
    await given(OperationName.failTranscription, { captureId, reason: 'Busy' });
    return { captureId, text: 'Buy paint' };
  },
  [OperationName.failTranscription]: async () => ({ captureId: await receivedVoiceCapture(), reason: 'Busy' }),
  [OperationName.renameTask]: async () => ({ taskId: await task(), title: 'Buy blue paint' }),
  [OperationName.createTask]: async () => {
    const projectId = await project();
    const tags = [{ taskTagId: crypto.randomUUID(), tagId: await tag() }];
    return { taskId: crypto.randomUUID(), projectId, parentId: await task({ projectId }), title: 'Measure the walls', position: 'a0', tags };
  },
  [OperationName.editTaskNote]: async () => ({ taskId: await task(), note: 'Two tins' }),
  [OperationName.completeTask]: async () => ({ taskId: await repeatingTask(await project()) }),
  [OperationName.reopenTask]: async () => {
    const projectId = await project();
    const taskId = await repeatingTask(projectId);
    await given(OperationName.completeTask, { taskId });
    await given(OperationName.dropProject, { projectId });
    return { taskId };
  },
  [OperationName.dropTask]: async () => ({ taskId: await task() }),
  [OperationName.skipTask]: async () => ({ taskId: await repeatingTask(await project()) }),
  [OperationName.deleteTask]: async () => ({ taskId: await repeatingTask(await project()) }),
  [OperationName.deferTask]: async () => ({ taskId: await task(), deferUntil: '2027-01-04T00:00:00.000Z' }),
  [OperationName.setTaskDue]: async () => ({ taskId: await task(), dueAt: '2027-01-04T17:00:00.000Z' }),
  [OperationName.flagTask]: async () => ({ taskId: await task() }),
  [OperationName.unflagTask]: async () => {
    const taskId = await task();
    await given(OperationName.flagTask, { taskId });
    return { taskId };
  },
  [OperationName.setTaskRepeat]: async () => ({ taskId: await task(), mode: 'after_completion', timeZone: 'Europe/London' }),
  [OperationName.reorderTask]: async () => ({ taskId: await task({ projectId: await project() }), position: 'a5' }),
  [OperationName.moveTask]: async () => ({ taskId: await repeatingTask(await project()), projectId: await project(), position: 'a5' }),
  [OperationName.nestTask]: async () => {
    const projectId = await project();
    return { taskId: await task({ projectId }), parentId: await task({ projectId }), position: 'a5' };
  },
  [OperationName.createFolder]: async () => ({ folderId: crypto.randomUUID(), name: 'Garden', parentId: await folder(), position: 'a0' }),
  [OperationName.renameFolder]: async () => ({ folderId: await folder(), name: 'House' }),
  [OperationName.moveFolder]: async () => ({ folderId: await folder(), parentId: await folder(), position: 'a5' }),
  [OperationName.deleteFolder]: async () => {
    const folderId = await folder();
    await given(OperationName.designateFolder, { scope: 'work', folderId });
    return { folderId };
  },
  [OperationName.createProject]: async () => ({ projectId: crypto.randomUUID(), name: 'Redecorate', kind: 'project', folderId: await folder(), position: 'a0' }),
  [OperationName.renameProject]: async () => ({ projectId: await project(), name: 'Repaint' }),
  [OperationName.moveProject]: async () => ({ projectId: await project(), folderId: await folder(), position: 'a5' }),
  [OperationName.deferProject]: async () => ({ projectId: await project(), deferUntil: '2027-01-04T00:00:00.000Z' }),
  [OperationName.setProjectDue]: async () => ({ projectId: await project(), dueAt: '2027-01-04T17:00:00.000Z' }),
  [OperationName.pauseProject]: async () => ({ projectId: await project() }),
  [OperationName.resumeProject]: async () => {
    const projectId = await project();
    await given(OperationName.pauseProject, { projectId });
    return { projectId };
  },
  [OperationName.completeProject]: async () => {
    const projectId = await project();
    await task({ projectId });
    return { projectId };
  },
  [OperationName.dropProject]: async () => ({ projectId: await project() }),
  [OperationName.reopenProject]: async () => {
    const projectId = await project();
    await given(OperationName.dropProject, { projectId });
    return { projectId };
  },
  [OperationName.deleteProject]: async () => {
    const projectId = await project();
    await task({ projectId });
    return { projectId };
  },
  [OperationName.createTag]: async () => ({ tagId: crypto.randomUUID(), name: 'Shops', parentId: await tag(), position: 'a0' }),
  [OperationName.renameTag]: async () => ({ tagId: await tag(), name: 'Out and about' }),
  [OperationName.moveTag]: async () => ({ tagId: await tag(), parentId: await tag(), position: 'a5' }),
  [OperationName.deleteTag]: async () => {
    const tagId = await tag();
    await task({ tagIds: [tagId, await tag(tagId)] });
    await given(OperationName.designatePeopleTag, { tagId });
    return { tagId };
  },
  [OperationName.tagTask]: async () => ({ taskTagId: crypto.randomUUID(), taskId: await task(), tagId: await tag() }),
  [OperationName.untagTask]: async () => {
    const tagId = await tag();
    return { taskId: await task({ tagIds: [tagId] }), tagId };
  },
  [OperationName.designateFolder]: async () => ({ scope: 'personal', folderId: await folder() }),
  [OperationName.designatePeopleTag]: async () => ({ tagId: await tag() }),
  [OperationName.resolveConflict]: async () => {
    const taskId = await task();
    await given(OperationName.renameTask, { taskId, title: 'Buy blue paint' });
    const offline = { ...request(OperationName.renameTask, { taskId, title: 'Buy green paint' }), seen: { [taskId]: { title: 'Buy paint' } } };
    assert.equal((await h.application.execute(offline)).outcome, 'applied');
    return { conflictId: (await h.application.conflicts()).at(-1)!.id };
  },
  [OperationName.undoDeletion]: async () => {
    const taskId = await task();
    await given(OperationName.deleteTask, { taskId });
    return { entity: 'task', id: taskId };
  },
  [OperationName.importOmniFocus]: async () => {
    const exported = await readFile(new URL('../../investigation/omnifocus/fixtures/representative.json', import.meta.url), 'utf8');
    return { ...(await planImport(readExport(JSON.parse(exported)))).records };
  },
};

interface Change {
  table: string;
  id: string;
  kind: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

// These record what happened, rather than being what it happened to.
const bookkeeping = ['schema_migrations', 'sessions', 'operations', 'changes'];

async function itemTables(): Promise<string[]> {
  const rows = await h.sql<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name NOT IN ${h.sql(bookkeeping)}`;
  return rows.map((row) => row.name);
}

/** Values as text, as a column and the JSON it is recorded in can hold the same value as different types. */
const plain = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).map(([column, value]) => [column, value === null ? null : String(value)]));

/** Every row there is, by table and id. */
async function snapshot(): Promise<Map<string, Map<string, Record<string, unknown>>>> {
  const rowsIn = async (table: string) => new Map((await h.sql`SELECT * FROM ${h.sql(table)}`).map(({ id, ...row }) => [id as string, plain(row)]));
  return new Map(await Promise.all((await itemTables()).map(async (table) => [table, await rowsIn(table)] as const)));
}

function differences(earlier: Awaited<ReturnType<typeof snapshot>>, later: Awaited<ReturnType<typeof snapshot>>): Change[] {
  const changes: Change[] = [];
  for (const [table, rows] of later) {
    const previous = earlier.get(table)!;
    for (const id of new Set([...previous.keys(), ...rows.keys()])) {
      const [was, is] = [previous.get(id), rows.get(id)];
      if (!was || !is) {
        changes.push({ table, id, kind: is ? 'create' : 'delete', before: was ?? null, after: is ?? null });
        continue;
      }
      const columns = Object.keys(is).filter((column) => was[column] !== is[column]);
      const only = (row: Record<string, unknown>) => Object.fromEntries(columns.map((column) => [column, row[column]]));
      if (columns.length > 0) changes.push({ table, id, kind: 'update', before: only(was), after: only(is) });
    }
  }
  return changes;
}

/** What a new row holds in the columns nothing was given for, which its change record leaves out. */
async function unsetColumns(table: string): Promise<Record<string, unknown>> {
  const columns = await h.sql<{ name: string; value: string | null }[]>`
    SELECT column_name AS name, column_default AS value FROM information_schema.columns WHERE table_name = ${table} AND column_name != 'id'`;
  const [row] = await h.sql.unsafe(`SELECT ${columns.map(({ name, value }) => `${value ?? 'NULL'} AS "${name}"`).join(', ')}`);
  return plain(row!);
}

async function recorded(opId: string): Promise<(Change & { entity: Entity })[]> {
  const rows = await h.sql`SELECT entity, entity_id, kind, before, after FROM changes WHERE operation_id = ${opId}`;
  return Promise.all(
    rows.map(async ({ entity, entity_id: id, kind, before, after }) => {
      const table = tables[entity as Entity];
      return {
        entity,
        table,
        id,
        kind,
        before: before && plain(before),
        after: after && (kind === 'create' ? { ...(await unsetColumns(table)), ...plain(after) } : plain(after)),
      };
    }),
  );
}

/** The item whose history a change belongs in, or null when it is not to an item. */
async function itemOf({ entity, id, before, after }: Change & { entity: Entity }): Promise<string | null> {
  switch (entity) {
    case 'task':
    case 'folder':
    case 'project':
    case 'tag':
      return id;
    case 'task_tag':
      return (after ?? before)!.task_id as string;
    case 'capture':
    case 'recording':
    case 'transcription':
      return (await h.application.capture(id))!.taskId;
    case 'setting':
    case 'conflict':
      return null;
  }
}

const inOrder = (changes: Change[]) =>
  changes.map(({ table, id, kind, before, after }) => ({ table, id, kind, before, after })).sort((a, b) => (a.table + a.id < b.table + b.id ? -1 : 1));

describe('every operation records exactly what it changed', () => {
  for (const [name, example] of Object.entries(examples)) {
    it(name, async () => {
      const operation = request(name, await example());
      const earlier = await snapshot();

      const result = await h.application.execute(operation);

      assert.equal(result.outcome, 'applied', JSON.stringify(result));
      const changed = differences(earlier, await snapshot());
      const records = await recorded(operation.opId);
      assert.notEqual(changed.length, 0, 'The example should change something.');
      assert.deepEqual(inOrder(records), inOrder(changed));
      for (const record of records) {
        const item = await itemOf(record);
        if (item === null) continue;
        const entry = (await h.application.history(item)).find((e) => e.opId === operation.opId);
        assert.ok(
          entry?.changes.some((c) => c.entity === record.entity && c.entityId === record.id),
          `The history of ${item} should include the change to its ${record.entity}.`,
        );
      }
    });
  }
});
