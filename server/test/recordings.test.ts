import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { serve } from '@hono/node-server';
import { operationMetadata, OperationName } from '@salamifocus/domain';
import { owner } from '../src/http/app.ts';
import { recordStoredRecordings } from '../src/recordings/recover.ts';
import { createHarness, createHttpHarness, request, type Harness } from './harness.ts';

let h: Harness;
let api: Awaited<ReturnType<typeof createHttpHarness>>;
let token: string;
const received: string[] = [];
before(async () => {
  h = await createHarness();
  api = await createHttpHarness(h, { recordingReceived: (captureId) => received.push(captureId) });
  token = await api.signIn('android');
});
after(() => h.close());

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** A voice capture whose row has reached the server, and the audio the phone holds for it. */
async function voiceCapture(bytes = randomBytes(10_000)) {
  const taskId = crypto.randomUUID();
  const captureId = crypto.randomUUID();
  const result = await h.application.execute(
    request(OperationName.captureVoice, { taskId, captureId, title: 'Voice capture, 13 Nov 2026, 08:30', recordingType: 'audio/aac', capturedAt: '2026-11-13T08:30:00.000Z' }),
  );
  assert.equal(result.outcome, 'applied');
  return { taskId, captureId, bytes };
}

const state = async (captureId: string, as = token) => {
  const response = await api.request(`/api/recordings/${captureId}/upload`, { token: as });
  return { status: response.status, body: (await response.json()) as { offset?: number; received?: boolean } };
};

function append(captureId: string, offset: number, body: Uint8Array | ReadableStream<Uint8Array>) {
  return api.http.request(`/api/recordings/${captureId}/upload`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${token}`, 'upload-offset': String(offset), 'content-type': 'application/offset+octet-stream' },
    body,
    duplex: 'half',
  } as RequestInit);
}

const finish = (captureId: string, bytes: Uint8Array, digest = sha256(bytes)) =>
  api.request(`/api/recordings/${captureId}/upload/complete`, { body: { size: bytes.byteLength, sha256: digest }, token });

const download = (captureId: string, as: string | null = token) => api.request(`/api/recordings/${captureId}`, { token: as ?? undefined });

/** A body that delivers `bytes` and then breaks off, as a dropped connection does. */
function breaksOffAfter(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      setTimeout(() => controller.error(new Error('connection lost')), 10);
    },
  });
}

async function uploadWhole(captureId: string, bytes: Uint8Array) {
  assert.equal((await append(captureId, 0, bytes)).status, 200);
  assert.equal((await finish(captureId, bytes)).status, 200);
}

describe('uploading a voice capture recording', () => {
  it('arrives in pieces, then is served to signed-in clients and recorded once in the task history', async () => {
    const { taskId, captureId, bytes } = await voiceCapture();
    assert.deepEqual((await state(captureId)).body, { offset: 0, received: false });

    const first = await append(captureId, 0, bytes.subarray(0, 4_000));
    assert.deepEqual(await first.json(), { offset: 4_000 });
    const second = await append(captureId, 4_000, bytes.subarray(4_000));
    assert.deepEqual(await second.json(), { offset: 10_000 });
    // Not playable until it is finished and checked.
    assert.equal((await download(captureId)).status, 404);
    assert.equal((await h.application.task(taskId))?.capture?.recording, null);

    const finished = await finish(captureId, bytes);

    assert.equal(finished.status, 200);
    const served = await download(captureId);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'audio/aac');
    // Kept out of the browser's cache, which would serve it without a session.
    assert.equal(served.headers.get('cache-control'), 'no-store');
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), new Uint8Array(bytes));
    const task = await h.application.task(taskId);
    assert.equal(task?.capture?.recording?.size, 10_000);
    assert.equal(task?.capture?.recording?.sha256, sha256(bytes));
    assert.deepEqual((await state(captureId)).body, { offset: 10_000, received: true });
    const history = await h.application.history(taskId);
    assert.deepEqual(history.map((entry) => [entry.operation, entry.source]), [
      ['capture_voice', 'test'],
      ['receive_recording', 'android'],
    ]);
    // So that transcription starts.
    assert.deepEqual(received.filter((id) => id === captureId), [captureId]);
  });

  it('keeps what arrived before an upload broke off, and carries on from there', async () => {
    const { captureId, bytes } = await voiceCapture();

    const broken = await append(captureId, 0, breaksOffAfter(bytes.subarray(0, 6_000)));
    assert.equal(broken.status, 400);
    const { body } = await state(captureId);
    assert.deepEqual(body, { offset: 6_000, received: false });

    assert.equal((await append(captureId, 6_000, bytes.subarray(6_000))).status, 200);
    assert.equal((await finish(captureId, bytes)).status, 200);
    assert.deepEqual(new Uint8Array(await (await download(captureId)).arrayBuffer()), new Uint8Array(bytes));
  });

  it('keeps what arrived when the connection drops part way through a real request', async () => {
    const { captureId, bytes } = await voiceCapture();
    const server = serve({ fetch: api.http.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await new Promise<void>((resolve) => {
        const req = httpRequest({
          host: '127.0.0.1',
          port,
          method: 'PATCH',
          path: `/api/recordings/${captureId}/upload`,
          headers: { authorization: `Bearer ${token}`, 'upload-offset': '0', 'content-length': String(bytes.byteLength) },
        });
        req.on('error', () => resolve());
        req.write(bytes.subarray(0, 3_000), () => setTimeout(() => req.destroy(), 100));
      });
      await waitUntil(async () => (await state(captureId)).body.offset === 3_000);
    } finally {
      server.close();
    }

    assert.equal((await append(captureId, 3_000, bytes.subarray(3_000))).status, 200);
    assert.equal((await finish(captureId, bytes)).status, 200);
  });

  it('refuses a piece sent from the wrong place, saying where to carry on from', async () => {
    const { captureId, bytes } = await voiceCapture();
    await append(captureId, 0, bytes.subarray(0, 2_000));

    const resent = await append(captureId, 0, bytes.subarray(0, 2_000));

    assert.equal(resent.status, 409);
    assert.equal(((await resent.json()) as { offset: number }).offset, 2_000);
    assert.equal((await state(captureId)).body.offset, 2_000);
  });

  it('says how much has arrived when asked to finish too soon', async () => {
    const { captureId, bytes } = await voiceCapture();
    await append(captureId, 0, bytes.subarray(0, 2_000));

    const early = await finish(captureId, bytes);

    assert.equal(early.status, 409);
    assert.equal(((await early.json()) as { offset: number }).offset, 2_000);
    assert.equal((await download(captureId)).status, 404);
  });

  it('discards what arrived if it does not match the recording, so the upload starts again', async () => {
    const { captureId, bytes } = await voiceCapture();
    const garbled = Uint8Array.from(bytes);
    garbled[5_000] = garbled[5_000]! ^ 0xff;
    await append(captureId, 0, garbled);

    const mismatched = await finish(captureId, bytes);

    assert.equal(mismatched.status, 409);
    assert.equal(((await mismatched.json()) as { offset: number }).offset, 0);
    assert.deepEqual((await state(captureId)).body, { offset: 0, received: false });
    await uploadWhole(captureId, bytes);
    assert.deepEqual(new Uint8Array(await (await download(captureId)).arrayBuffer()), new Uint8Array(bytes));
  });

  it('answers a finish retried after its answer was lost without recording the recording twice', async () => {
    const { taskId, captureId, bytes } = await voiceCapture();
    await uploadWhole(captureId, bytes);

    const retried = await finish(captureId, bytes);

    assert.equal(retried.status, 200);
    assert.equal((await append(captureId, bytes.byteLength, bytes)).status, 409);
    assert.equal((await finish(captureId, randomBytes(10))).status, 409);
    const history = await h.application.history(taskId);
    assert.equal(history.filter((entry) => entry.operation === 'receive_recording').length, 1);
  });

  it('records a recording stored whole by an attempt that stopped before recording it', async () => {
    const { taskId, captureId, bytes } = await voiceCapture();
    await append(captureId, 0, bytes);
    // What a server stopped between storing the file and recording it leaves behind.
    await api.recordings.finish(captureId, 'audio/aac', { size: bytes.byteLength, sha256: sha256(bytes) });

    assert.deepEqual((await state(captureId)).body, { offset: bytes.byteLength, received: false });
    const again = await append(captureId, 0, bytes);
    assert.equal(again.status, 409);
    assert.equal(((await again.json()) as { offset: number }).offset, bytes.byteLength);
    assert.equal((await finish(captureId, bytes)).status, 200);
    assert.notEqual((await h.application.task(taskId))?.capture?.recording, null);
  });

  it('records on starting a recording stored whole that the database has no record of', async () => {
    const { taskId, captureId, bytes } = await voiceCapture();
    await append(captureId, 0, bytes);
    // What a database restored from before the recording arrived leaves behind, once the phone has deleted its copy.
    await api.recordings.finish(captureId, 'audio/aac', { size: bytes.byteLength, sha256: sha256(bytes) });

    assert.ok((await recordStoredRecordings(h.application, api.recordings, owner)) >= 1);
    assert.equal((await h.application.task(taskId))?.capture?.recording?.sha256, sha256(bytes));
    assert.equal((await download(captureId)).status, 200);
    assert.deepEqual((await h.application.history(taskId)).map((entry) => entry.operation), ['capture_voice', 'receive_recording']);
    assert.equal(await recordStoredRecordings(h.application, api.recordings, owner), 0);
  });

  it('waits for the voice capture itself to reach the server', async () => {
    const captureId = crypto.randomUUID();

    assert.equal((await state(captureId)).status, 404);
    assert.equal((await append(captureId, 0, randomBytes(10))).status, 404);
  });

  it('only takes recordings for voice captures', async () => {
    const taskId = crypto.randomUUID();
    const captureId = crypto.randomUUID();
    await h.application.execute(request(OperationName.captureText, { taskId, captureId, text: 'Typed', capturedAt: '2026-11-13T08:30:00.000Z' }));

    assert.equal((await state(captureId)).status, 404);
    assert.equal((await append(captureId, 0, randomBytes(10))).status, 404);
  });

  it('serves recordings only to a signed-in client', async () => {
    const { captureId, bytes } = await voiceCapture();
    await uploadWhole(captureId, bytes);
    const other = await api.signIn('web');
    await api.request('/api/auth/sign-out', { method: 'POST', token: other });

    assert.equal((await download(captureId, null)).status, 401);
    assert.equal((await download(captureId, other)).status, 401);
    assert.equal((await state(captureId, other)).status, 401);
    const web = await api.signIn('web');
    assert.equal((await download(captureId, web)).status, 200);
  });

  it('cannot be marked as received through a client sync queue', async () => {
    const { captureId } = await voiceCapture();

    const response = await api.request('/api/sync/upload', {
      token,
      body: {
        entries: [
          {
            op: 'PUT',
            table: 'recordings',
            id: captureId,
            data: { size: 10, sha256: '0'.repeat(64), received_at: '2026-11-13T08:31:00.000Z' },
            metadata: operationMetadata(OperationName.receiveRecording),
          },
        ],
      },
    });

    const { results } = (await response.json()) as { results: { outcome: string }[] };
    assert.equal(results[0]?.outcome, 'rejected');
    assert.equal((await h.application.capture(captureId))?.recording, null);
  });
});

async function waitUntil(condition: () => Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('Gave up waiting.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
