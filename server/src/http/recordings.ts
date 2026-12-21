import { Readable } from 'node:stream';
import { OperationName } from '@salamifocus/domain';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { Application, CaptureView } from '../application/index.ts';
import type { Actor } from '../application/types.ts';
import type { Session } from '../auth/sessions.ts';
import { AlreadyStored, OffsetMismatch, TooLarge, type RecordingStore } from '../recordings/store.ts';

type Env = { Variables: { session: Session } };

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class BrokenOff extends Error {}

/**
 * Voice capture recordings, uploaded in pieces so an interrupted upload carries on where it stopped: ask how much
 * has arrived, append the rest, then finish with the size and SHA-256 the phone holds. Only a finished recording is
 * recorded (by the receive_recording operation) and served.
 */
export function addRecordingRoutes(
  http: Hono<Env>,
  {
    application,
    store,
    owner,
    requireSession,
    received = () => {},
  }: {
    application: Application;
    store: RecordingStore;
    owner: Actor;
    requireSession: MiddlewareHandler<Env>;
    /** Called once a recording has been stored and recorded. */
    received?: (captureId: string) => void;
  },
) {
  async function voiceCapture(c: Context<Env>): Promise<(CaptureView & { recordingType: string }) | null> {
    const id = c.req.param('id') ?? '';
    if (!uuidPattern.test(id)) return null;
    const capture = await application.capture(id);
    return capture?.recordingType ? (capture as CaptureView & { recordingType: string }) : null;
  }

  // Also the answer while the capture's own row has not reached the server yet, so the phone tries again later.
  const notFound = (c: Context<Env>) => c.json({ error: 'There is no voice capture with that id.' }, 404);

  http.get('/api/recordings/:id/upload', requireSession, async (c) => {
    const capture = await voiceCapture(c);
    if (!capture) return notFound(c);
    if (capture.recording) return c.json({ offset: capture.recording.size, received: true });
    const { offset } = await store.received(capture.id, capture.recordingType);
    return c.json({ offset, received: false });
  });

  http.patch('/api/recordings/:id/upload', requireSession, async (c) => {
    const capture = await voiceCapture(c);
    if (!capture) return notFound(c);
    if (capture.recording) return c.json({ error: 'The recording has already been received.', offset: capture.recording.size, received: true }, 409);
    const offset = Number(c.req.header('upload-offset'));
    if (!Number.isSafeInteger(offset) || offset < 0) return c.json({ error: 'Upload-Offset must say how many bytes the server already holds.' }, 400);
    try {
      const received = await store.append(capture.id, capture.recordingType, offset, guarded(c.req.raw.body));
      return c.json({ offset: received });
    } catch (error) {
      if (error instanceof OffsetMismatch) return c.json({ error: error.message, offset: error.offset }, 409);
      // Stored whole but not yet recorded: the phone finishes it.
      if (error instanceof AlreadyStored) {
        const { offset: stored } = await store.received(capture.id, capture.recordingType);
        return c.json({ error: error.message, offset: stored }, 409);
      }
      if (error instanceof TooLarge) return c.json({ error: error.message }, 413);
      if (error instanceof BrokenOff) return c.json({ error: 'The upload broke off; what arrived is kept.' }, 400);
      throw error;
    }
  });

  http.post('/api/recordings/:id/upload/complete', requireSession, async (c) => {
    const capture = await voiceCapture(c);
    if (!capture) return notFound(c);
    const body = await c.req.json().catch(() => null);
    const size = body?.size;
    const sha256 = typeof body?.sha256 === 'string' ? body.sha256.toLowerCase() : '';
    if (!Number.isSafeInteger(size) || size < 0 || !/^[0-9a-f]{64}$/.test(sha256)) {
      return c.json({ error: 'Expected { size, sha256 } for the whole recording.' }, 400);
    }
    if (capture.recording) {
      // A retry after the answer to an earlier, successful finish was lost.
      if (capture.recording.sha256 === sha256) return c.json({ received: true });
      return c.json({ error: 'A different recording has already been received for this capture.' }, 409);
    }
    try {
      await store.finish(capture.id, capture.recordingType, { size, sha256 });
    } catch (error) {
      if (error instanceof OffsetMismatch) return c.json({ error: error.message, offset: error.offset }, 409);
      if (error instanceof AlreadyStored) return c.json({ error: error.message }, 409);
      throw error;
    }
    const session = c.get('session');
    // One operation per recording, however many times finishing it is retried.
    const result = await application.execute({
      opId: `receive_recording:${capture.id}`,
      name: OperationName.receiveRecording,
      args: { captureId: capture.id, size, sha256 },
      actor: owner,
      sessionId: session.id,
      source: session.client,
    });
    if (result.outcome === 'rejected') return c.json({ error: result.reason }, 409);
    received(capture.id);
    return c.json({ received: true });
  });

  http.get('/api/recordings/:id', requireSession, async (c) => {
    const capture = await voiceCapture(c);
    if (!capture?.recording) return c.json({ error: 'That recording has not been uploaded.' }, 404);
    const file = await store.open(capture.id, capture.recordingType);
    if (!file) return c.json({ error: 'That recording is missing from the server.' }, 404);
    return new Response(Readable.toWeb(file.stream as Readable) as ReadableStream, {
      headers: {
        'content-type': capture.recordingType,
        'content-length': String(file.size),
        // Not kept by the browser, which would then serve it without a session. The web client keeps its own copy.
        'cache-control': 'no-store',
      },
    });
  });
}

async function* guarded(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Uint8Array> {
  if (!body) return;
  try {
    for await (const chunk of body) yield chunk;
  } catch {
    throw new BrokenOff();
  }
}
