import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { OperationName } from '@salamifocus/domain';
import { RecordingStore } from '../src/recordings/store.ts';
import { operationsFromCrud } from '../src/sync/crud.ts';
import { vocabularyPrompt, type Recording, type Transcriber } from '../src/transcription/transcriber.ts';
import { TranscriptionWorker, type TranscriptionWorkerOptions } from '../src/transcription/worker.ts';
import type { Application } from '../src/application/index.ts';
import type { OperationRequest } from '../src/application/types.ts';
import { createHarness, owner, renameRequest, request, type Harness } from './harness.ts';

const placeholder = 'Voice capture, 13 Nov 2026, 08:30';
const minute = 60_000;

let h: Harness;
let store: RecordingStore;
before(async () => {
  h = await createHarness();
  const dir = await mkdtemp(join(tmpdir(), 'salamifocus-transcription-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  store = new RecordingStore(dir);
  await store.prepare();
});
after(() => h.close());

/** A transcriber whose every answer a test decides: a transcript, a failure, or a promise it settles later. */
class ScriptedTranscriber implements Transcriber {
  calls: { recording: Recording; vocabulary: string }[] = [];
  answer: (recording: Recording) => Promise<string> = async () => {
    throw new Error('No answer scripted.');
  };
  transcribe(recording: Recording, vocabulary: string): Promise<string> {
    this.calls.push({ recording, vocabulary });
    return this.answer(recording);
  }
}

let transcriber: ScriptedTranscriber;
const quietLog = { warn() {}, error() {} };
const worker = (options: Partial<TranscriptionWorkerOptions> = {}) =>
  new TranscriptionWorker({ application: h.application, store, transcriber, owner, clock: h.clock.now, log: quietLog, ...options });
beforeEach(() => {
  transcriber = new ScriptedTranscriber();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

/** A voice capture whose recording the server holds whole, as after the phone's upload. */
async function receivedVoiceCapture() {
  const taskId = crypto.randomUUID();
  const captureId = crypto.randomUUID();
  const captured = await h.application.execute(
    request(OperationName.captureVoice, { taskId, captureId, title: placeholder, recordingType: 'audio/aac', capturedAt: '2026-11-13T08:30:00.000Z' }),
  );
  assert.equal(captured.outcome, 'applied');
  const audio = randomBytes(2_000);
  await writeFile(store.path(captureId, 'audio/aac'), audio);
  const sha256 = createHash('sha256').update(audio).digest('hex');
  const received = await h.application.execute(request(OperationName.receiveRecording, { captureId, size: audio.byteLength, sha256 }));
  assert.equal(received.outcome, 'applied');
  return { taskId, captureId, sha256 };
}

const task = async (taskId: string) => (await h.application.task(taskId))!;
const callsFor = (captureId: string) => transcriber.calls.filter((call) => call.recording.captureId === captureId).length;

/** The application, except that recording the operation `name` for `captureId` throws, as if the database had gone away. */
function failingToRecord(name: string, captureId: string): Application {
  return new Proxy(h.application, {
    get(target, property) {
      if (property === 'execute') {
        return (operation: OperationRequest) =>
          operation.name === name && (operation.args as { captureId?: string }).captureId === captureId
            ? Promise.reject(new Error('Connection lost'))
            : target.execute(operation);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Transcribes everything still waiting, failing every other capture's attempt, so earlier tests' captures stay out of the way. */
function only(captureId: string, answer: () => Promise<string>) {
  transcriber.answer = async (recording) => {
    if (recording.captureId !== captureId) throw new Error('Not this one.');
    return answer();
  };
}

describe('transcribing voice captures', () => {
  it('transcribes a recording once it arrives, keeping the transcript and making it the placeholder title', async () => {
    const { taskId, captureId } = await receivedVoiceCapture();
    only(captureId, async () => ' Book the ferry \n');
    await worker().runDue();

    const transcribed = await task(taskId);
    assert.equal(transcribed.title, 'Book the ferry');
    assert.equal(transcribed.capture?.transcription?.text, 'Book the ferry');
    assert.equal(transcribed.capture?.transcription?.failure, null);
    assert.equal(transcribed.capture?.recording?.size, 2_000);
    const call = transcriber.calls.find((c) => c.recording.captureId === captureId)!;
    assert.deepEqual(call.recording, { captureId, type: 'audio/aac', path: store.path(captureId, 'audio/aac') });

    const entry = (await h.application.history(taskId)).at(-1)!;
    assert.equal(entry.operation, OperationName.transcribeRecording);
    assert.equal(entry.source, 'transcription');
    assert.deepEqual(
      entry.changes.map((c) => [c.entity, c.kind]),
      [['transcription', 'create'], ['task', 'update']],
    );
    assert.deepEqual(entry.changes[1]!.before, { title: placeholder });
  });

  it('leaves a title the user has already changed, with the transcript beside it', async () => {
    const { taskId, captureId } = await receivedVoiceCapture();
    assert.equal((await h.application.execute(renameRequest(taskId, 'Ferry'))).outcome, 'applied');
    only(captureId, async () => 'Book the ferry');
    await worker().runDue();

    const transcribed = await task(taskId);
    assert.equal(transcribed.title, 'Ferry');
    assert.equal(transcribed.capture?.transcription?.text, 'Book the ferry');
  });

  it('counts a rename made while the recording is being transcribed as the user\'s, and keeps it', async () => {
    const { taskId, captureId } = await receivedVoiceCapture();
    const answer = deferred<string>();
    only(captureId, () => answer.promise);
    const pass = worker().runDue();
    await waitUntil(() => callsFor(captureId) === 1);

    await h.application.execute(renameRequest(taskId, 'Ferry'));
    answer.resolve('Book the ferry');
    await pass;
    assert.equal((await task(taskId)).title, 'Ferry');

    // And a rename after the transcript replaces it.
    const other = await receivedVoiceCapture();
    only(other.captureId, async () => 'Pay the invoice');
    await worker().runDue();
    await h.application.execute(renameRequest(other.taskId, 'Invoice'));
    assert.equal((await task(other.taskId)).title, 'Invoice');
    assert.equal((await task(other.taskId)).capture?.transcription?.text, 'Pay the invoice');
  });

  it('keeps the placeholder title when nothing was heard', async () => {
    for (const heard of ['', ' … \n']) {
      const { taskId, captureId } = await receivedVoiceCapture();
      only(captureId, async () => heard);
      await worker().runDue();
      const transcribed = await task(taskId);
      assert.equal(transcribed.title, placeholder);
      assert.equal(transcribed.capture?.transcription?.text, heard.trim());
    }
  });

  it('changes nothing when a transcript is delivered a second time', async () => {
    const { taskId, captureId } = await receivedVoiceCapture();
    // Two attempts overlap, as when a slow one is still under way after a restart, and hear it differently.
    const [first, second] = [deferred<string>(), deferred<string>()];
    const answers = [first, second];
    only(captureId, () => answers.shift()!.promise);
    const passes = [worker().runDue(), worker().runDue()];
    await waitUntil(() => callsFor(captureId) === 2);
    first.resolve('Book the ferry');
    await waitUntil(async () => (await task(taskId)).capture?.transcription != null);
    await h.application.execute(renameRequest(taskId, 'Ferry tickets'));
    second.resolve('Look at the fairy');
    await Promise.all(passes);

    const transcribed = await task(taskId);
    assert.equal(transcribed.title, 'Ferry tickets');
    assert.equal(transcribed.capture?.transcription?.text, 'Book the ferry');
    const transcriptions = (await h.application.history(taskId)).filter((e) => e.operation === OperationName.transcribeRecording);
    assert.equal(transcriptions.length, 1);
    assert.equal((await h.application.operation(transcriptions[0]!.opId))?.deliveries, 2);
  });

  it('retries a failure with a growing delay, then shows it as failed, without touching the recording', async () => {
    const { taskId, captureId, sha256 } = await receivedVoiceCapture();
    only(captureId, async () => {
      throw new Error('The transcription service answered 503: Overloaded');
    });
    const w = worker();
    const attemptsAfter = async (ms: number) => {
      h.clock.advance(ms);
      await w.runDue();
      return callsFor(captureId);
    };

    assert.equal(await attemptsAfter(0), 1);
    assert.equal(await attemptsAfter(minute - 1), 1);
    assert.equal(await attemptsAfter(1), 2);
    assert.equal(await attemptsAfter(5 * minute), 3);
    assert.equal((await task(taskId)).capture?.transcription, null, 'not shown as failed while it is still being retried');
    assert.equal(await attemptsAfter(30 * minute), 4);

    const failed = await task(taskId);
    assert.equal(failed.title, placeholder);
    assert.equal(failed.capture?.transcription?.text, null);
    assert.equal(failed.capture?.transcription?.failure, 'The transcription service answered 503: Overloaded');
    assert.equal(failed.capture?.recording?.sha256, sha256);
    assert.equal((await store.describe(captureId, 'audio/aac'))?.sha256, sha256);

    // Still retried, less often, without recording the failure again.
    assert.equal(await attemptsAfter(6 * 60 * minute - 1), 4);
    assert.equal(await attemptsAfter(1), 5);
    assert.equal((await h.application.history(taskId)).filter((e) => e.operation === OperationName.failTranscription).length, 1);

    only(captureId, async () => 'Book the ferry');
    await attemptsAfter(6 * 60 * minute);
    const transcribed = await task(taskId);
    assert.equal(transcribed.title, 'Book the ferry');
    assert.deepEqual(
      { ...transcribed.capture?.transcription, transcribedAt: undefined },
      { text: 'Book the ferry', transcribedAt: undefined, failure: null, failedAt: null },
    );
  });

  it('records a failure whose reason is cut short through an emoji', async () => {
    const { taskId, captureId } = await receivedVoiceCapture();
    only(captureId, async () => {
      throw new Error(`${'a'.repeat(499)}😀`);
    });
    await worker({ retryDelaysMs: [] }).runDue();
    assert.equal((await task(taskId)).capture?.transcription?.failure, `${'a'.repeat(499)}\uFFFD`);
  });

  it('keeps a recording whose outcome cannot be recorded from holding up the ones after it', async () => {
    for (const operation of [OperationName.transcribeRecording, OperationName.failTranscription]) {
      const stuck = await receivedVoiceCapture();
      const next = await receivedVoiceCapture();
      transcriber.answer = async ({ captureId }) => {
        if (captureId === next.captureId) return 'Book the ferry';
        if (captureId === stuck.captureId && operation === OperationName.transcribeRecording) return 'Pay the invoice';
        throw new Error('Overloaded');
      };
      const w = worker({ application: failingToRecord(operation, stuck.captureId), retryDelaysMs: [] });
      await assert.rejects(w.runDue(), /Connection lost/, operation);

      // The next pass, after the worker's pause for a fault, goes on to the next recording without retrying this one.
      h.clock.advance(minute);
      await w.runDue();
      assert.equal((await task(next.taskId)).title, 'Book the ferry', operation);
      assert.equal(callsFor(stuck.captureId), 1, operation);
      assert.equal((await task(stuck.taskId)).title, placeholder, operation);
    }
  });

  it('tries a failed transcription again at once after a restart', async () => {
    const { taskId, captureId } = await receivedVoiceCapture();
    const fail = async () => {
      throw new Error('Could not reach the transcription service (ECONNREFUSED).');
    };
    only(captureId, fail);
    const before = worker();
    for (const wait of [0, minute, 5 * minute, 30 * minute]) {
      h.clock.advance(wait);
      await before.runDue();
    }
    assert.notEqual((await task(taskId)).capture?.transcription?.failure, null);

    const restarted = worker();
    await restarted.runDue();
    assert.equal(callsFor(captureId), 5);
    // A failure after the restart is not recorded again.
    assert.equal((await h.application.history(taskId)).filter((e) => e.operation === OperationName.failTranscription).length, 1);
  });

  it('only transcribes voice captures whose recordings have arrived', async () => {
    const taskId = crypto.randomUUID();
    const captureId = crypto.randomUUID();
    await h.application.execute(request(OperationName.captureVoice, { taskId, captureId, title: placeholder, recordingType: 'audio/aac', capturedAt: '2026-11-13T08:30:00.000Z' }));
    await h.application.execute(request(OperationName.captureText, { taskId: crypto.randomUUID(), captureId: crypto.randomUUID(), text: 'Typed' }));
    transcriber.answer = async () => 'Anything';
    await worker().runDue();
    assert.equal(callsFor(captureId), 0);
    assert.equal((await h.application.untranscribedRecordings()).length, 0);
  });

  it('offers the names of people, open projects and tags as vocabulary', async () => {
    const people = crypto.randomUUID();
    const sam = crypto.randomUUID();
    const errands = crypto.randomUUID();
    const done = crypto.randomUUID();
    for (const r of [
      request(OperationName.createTag, { tagId: errands, name: 'Errands', parentId: null, position: 'a0' }),
      request(OperationName.createTag, { tagId: people, name: 'People', parentId: null, position: 'a1' }),
      request(OperationName.createTag, { tagId: sam, name: 'Sam Okafor', parentId: people, position: 'a0' }),
      request(OperationName.designatePeopleTag, { tagId: people }),
      request(OperationName.createProject, { projectId: crypto.randomUUID(), name: 'Halloway  invoice', kind: 'project', folderId: null, position: 'a0' }),
      request(OperationName.createProject, { projectId: done, name: 'Old project', kind: 'project', folderId: null, position: 'a1' }),
      request(OperationName.completeProject, { projectId: done }),
    ]) {
      assert.equal((await h.application.execute(r)).outcome, 'applied', r.name);
    }
    const { captureId } = await receivedVoiceCapture();
    only(captureId, async () => 'Ask Sam about the Halloway invoice');
    await worker().runDue();
    assert.equal(transcriber.calls.find((c) => c.recording.captureId === captureId)?.vocabulary, 'Sam Okafor, Halloway invoice, Errands, People');
  });

  it('keeps the vocabulary short enough for any provider, in order, leaving out names that do not fit', () => {
    const long = 'x'.repeat(590);
    assert.equal(vocabularyPrompt(['Sam', ' Sam ', long, 'Too long to fit now', 'Al']), `Sam, ${long}, Al`);
    assert.ok(vocabularyPrompt(Array.from({ length: 200 }, (_, i) => `Project ${i}`)).length <= 600);
  });

  it('does not accept transcripts from clients', () => {
    for (const name of [OperationName.transcribeRecording, OperationName.failTranscription]) {
      const metadata = JSON.stringify({ op_id: crypto.randomUUID(), op: name });
      const [submitted] = operationsFromCrud([{ op: 'PUT', table: 'transcriptions', id: crypto.randomUUID(), data: { text: 'Mine' }, metadata }]);
      assert.equal(submitted?.invalid?.code, 'malformed_operation');
    }
  });
});

describe('the transcription worker in the background', () => {
  it('starts on recordings waiting when it starts, and on one that arrives when woken', async () => {
    transcriber.answer = async (recording) => `Heard ${recording.captureId}`;
    const background = new TranscriptionWorker({ application: h.application, store, transcriber, owner, log: quietLog });
    const waiting = await receivedVoiceCapture();
    background.start();
    try {
      await waitUntil(async () => (await task(waiting.taskId)).title === `Heard ${waiting.captureId}`);
      const arrived = await receivedVoiceCapture();
      background.wake();
      await waitUntil(async () => (await task(arrived.taskId)).title === `Heard ${arrived.captureId}`);
    } finally {
      await background.stop();
    }
  });
});

async function waitUntil(condition: () => boolean | Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
