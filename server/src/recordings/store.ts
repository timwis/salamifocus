import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** The most one recording may hold: hours of speech at the phone's bit rate. */
export const maxRecordingBytes = 256 * 1024 * 1024;

const extensions: Record<string, string> = { 'audio/aac': 'aac' };

/** The upload is not where the client thinks it is; it should carry on from `offset`. */
export class OffsetMismatch extends Error {
  readonly offset: number;
  constructor(offset: number, message: string) {
    super(message);
    this.offset = offset;
  }
}

/** The recording has already been stored whole, so nothing more can be added to it. */
export class AlreadyStored extends Error {}

export class TooLarge extends Error {}

/**
 * Voice capture recordings on disk, each named after its capture. An upload
 * grows a partial file, which only becomes the recording once its size and
 * SHA-256 match what the phone holds, so a recording on disk is always whole.
 */
export class RecordingStore {
  readonly #root: string;
  readonly #partials: string;
  readonly #locks = new Map<string, Promise<unknown>>();

  constructor(root: string) {
    this.#root = root;
    this.#partials = join(root, 'partial');
  }

  async prepare(): Promise<void> {
    await mkdir(this.#partials, { recursive: true });
  }

  /** Where a whole recording is kept. */
  path(captureId: string, type: string): string {
    return join(this.#root, `${captureId}.${extensions[type] ?? 'bin'}`);
  }

  #partial(captureId: string): string {
    return join(this.#partials, captureId);
  }

  /** The captures whose recordings are stored whole. */
  async stored(): Promise<string[]> {
    const names = await readdir(this.#root);
    return names.flatMap((name) => /^([0-9a-f-]{36})\.[a-z0-9]+$/.exec(name)?.[1] ?? []);
  }

  /** The size and SHA-256 of a recording stored whole, or null if it is not. */
  async describe(captureId: string, type: string): Promise<{ size: number; sha256: string } | null> {
    const path = this.path(captureId, type);
    const whole = await size(path);
    return whole === null ? null : { size: whole, sha256: await digest(path) };
  }

  /** How many bytes of the recording have arrived, and whether it is stored whole. */
  async received(captureId: string, type: string): Promise<{ offset: number; stored: boolean }> {
    const whole = await size(this.path(captureId, type));
    if (whole !== null) return { offset: whole, stored: true };
    return { offset: (await size(this.#partial(captureId))) ?? 0, stored: false };
  }

  /**
   * Appends what arrives in `body` to the partial recording, which must already hold exactly `offset` bytes.
   * If the body breaks off, what did arrive is kept, so the next attempt carries on from there.
   */
  append(captureId: string, type: string, offset: number, body: AsyncIterable<Uint8Array>): Promise<number> {
    return this.#exclusively(captureId, async () => {
      if ((await size(this.path(captureId, type))) !== null) throw new AlreadyStored('The recording is already stored.');
      const path = this.#partial(captureId);
      const current = (await size(path)) ?? 0;
      if (current !== offset) throw new OffsetMismatch(current, `The server holds ${current} bytes of this recording, not ${offset}.`);
      const file = await open(path, 'a');
      let written = current;
      try {
        for await (const chunk of body) {
          if (written + chunk.byteLength > maxRecordingBytes) throw new TooLarge('The recording is too large.');
          await file.write(chunk);
          written += chunk.byteLength;
        }
      } finally {
        await file.sync();
        await file.close();
      }
      return written;
    });
  }

  /**
   * Makes the partial recording the stored one, if it is exactly what the phone holds. A partial recording that
   * cannot become it is thrown away, so the upload starts again. Finishing a recording already stored whole
   * succeeds if it matches.
   */
  finish(captureId: string, type: string, expected: { size: number; sha256: string }): Promise<void> {
    return this.#exclusively(captureId, async () => {
      const destination = this.path(captureId, type);
      if ((await size(destination)) !== null) {
        if ((await digest(destination)) !== expected.sha256) throw new AlreadyStored('A different recording is already stored under this capture.');
        return;
      }
      const path = this.#partial(captureId);
      const current = (await size(path)) ?? 0;
      if (current < expected.size) throw new OffsetMismatch(current, `The server holds ${current} of ${expected.size} bytes.`);
      if (current > expected.size || (await digest(path)) !== expected.sha256) {
        await rm(path, { force: true });
        throw new OffsetMismatch(0, 'What arrived does not match the recording, so it has been discarded.');
      }
      await rename(path, destination);
      await syncDirectory(this.#root);
    });
  }

  /** The stored recording, or null if it has not arrived whole. */
  async open(captureId: string, type: string): Promise<{ size: number; stream: NodeJS.ReadableStream } | null> {
    const path = this.path(captureId, type);
    const bytes = await size(path);
    return bytes === null ? null : { size: bytes, stream: createReadStream(path) };
  }

  // One request at a time per recording, so a retry overlapping a stalled attempt cannot interleave writes.
  async #exclusively<T>(captureId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(captureId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    this.#locks.set(captureId, next);
    try {
      return await next;
    } finally {
      if (this.#locks.get(captureId) === next) this.#locks.delete(captureId);
    }
  }
}

async function size(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
