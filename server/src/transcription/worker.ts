import { OperationName } from '@salamifocus/domain';
import type { Application } from '../application/index.ts';
import type { Actor, UntranscribedRecording } from '../application/types.ts';
import type { RecordingStore } from '../recordings/store.ts';
import { vocabularyPrompt, type Transcriber } from './transcriber.ts';

/** How long to wait before each retry of a failed transcription. Once the last retry has failed too, the failure shows. */
export const defaultRetryDelaysMs = [60_000, 5 * 60_000, 30 * 60_000];

export interface TranscriptionWorkerOptions {
  application: Application;
  store: RecordingStore;
  transcriber: Transcriber;
  owner: Actor;
  clock?: () => Date;
  retryDelaysMs?: readonly number[];
  /** How often a transcription that shows as failed is tried again. */
  failedRetryMs?: number;
  log?: Pick<Console, 'warn' | 'error'>;
}

// The longest a recording waits if nothing wakes the worker, as a safety net.
const pollMs = 5 * 60_000;
const faultDelayMs = 60_000;

/**
 * Transcribes voice captures in the background once their recordings have arrived, one at a time, recording each
 * transcript through the transcribe_recording operation. A failure is retried after each of the retry delays, then
 * recorded so it shows, then retried every `failedRetryMs`. Retry counts are kept in memory, so after a restart every
 * recording still without a transcript, failed or not, is tried again at once.
 */
export class TranscriptionWorker {
  readonly #application: Application;
  readonly #store: RecordingStore;
  readonly #transcriber: Transcriber;
  readonly #owner: Actor;
  readonly #clock: () => Date;
  readonly #retryDelaysMs: readonly number[];
  readonly #failedRetryMs: number;
  readonly #log: Pick<Console, 'warn' | 'error'>;
  /** Failed attempts so far, and when the next is due, for each recording that has failed since this worker started. */
  readonly #retries = new Map<string, { failures: number; dueAt: number }>();
  #timer: NodeJS.Timeout | null = null;
  #pass: Promise<void> | null = null;
  #again = false;
  #stopped = false;

  constructor(options: TranscriptionWorkerOptions) {
    this.#application = options.application;
    this.#store = options.store;
    this.#transcriber = options.transcriber;
    this.#owner = options.owner;
    this.#clock = options.clock ?? (() => new Date());
    this.#retryDelaysMs = options.retryDelaysMs ?? defaultRetryDelaysMs;
    this.#failedRetryMs = options.failedRetryMs ?? 6 * 60 * 60_000;
    this.#log = options.log ?? console;
  }

  /** Tries each recording without a transcript whose attempt is due, one at a time, and resolves once all have been tried. */
  async runDue(): Promise<void> {
    const pending = await this.#application.untranscribedRecordings();
    const ids = new Set(pending.map((recording) => recording.captureId));
    for (const id of this.#retries.keys()) if (!ids.has(id)) this.#retries.delete(id);
    const now = this.#clock().getTime();
    const due = pending.filter((recording) => (this.#retries.get(recording.captureId)?.dueAt ?? now) <= now);
    if (due.length === 0) return;
    const vocabulary = vocabularyPrompt(await this.#application.vocabulary());
    for (const recording of due) {
      if (this.#stopped) return;
      await this.#attempt(recording, vocabulary);
    }
  }

  /** Starts transcribing in the background: now, whenever woken, and when retries fall due. */
  start(): void {
    this.#stopped = false;
    this.#schedule(0);
  }

  /** Looks for recordings to transcribe now, for example because one has just arrived. */
  wake(): void {
    this.#schedule(0);
  }

  /** Stops scheduling attempts, and waits for one under way to finish. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#pass;
  }

  async #attempt({ captureId, recordingType, failed }: UntranscribedRecording, vocabulary: string): Promise<void> {
    let text: string;
    try {
      text = await this.#transcriber.transcribe({ captureId, type: recordingType, path: this.#store.path(captureId, recordingType) }, vocabulary);
    } catch (error) {
      await this.#failed(captureId, failed, error instanceof Error ? error.message : String(error));
      return;
    }
    // One operation per recording, so a transcript delivered again (by an attempt that overlapped this one, say) is
    // recognised and changes nothing.
    const result = await this.#application
      .execute({
        opId: `transcribe_recording:${captureId}`,
        name: OperationName.transcribeRecording,
        args: { captureId, text },
        actor: this.#owner,
        source: 'transcription',
      })
      .catch((error: unknown) => {
        // Waits like a failure, so a recording that keeps faulting doesn't hold up the ones after it.
        this.#backOff(captureId, failed);
        throw error;
      });
    if (result.outcome === 'rejected') await this.#failed(captureId, failed, `The transcript could not be recorded: ${result.reason}`);
    else this.#retries.delete(captureId);
  }

  async #failed(captureId: string, alreadyShown: boolean, reason: string): Promise<void> {
    const failures = this.#backOff(captureId, alreadyShown);
    this.#log.warn(`Transcribing the recording of voice capture ${captureId} failed (attempt ${failures}): ${reason}`);
    if (alreadyShown || failures <= this.#retryDelaysMs.length) return;
    await this.#application.execute({
      opId: crypto.randomUUID(),
      name: OperationName.failTranscription,
      args: { captureId, reason },
      actor: this.#owner,
      source: 'transcription',
    });
  }

  /** Counts a failed attempt and schedules the next, returning how many have failed. */
  #backOff(captureId: string, alreadyShown: boolean): number {
    const failures = (this.#retries.get(captureId)?.failures ?? 0) + 1;
    const delayMs = alreadyShown ? this.#failedRetryMs : (this.#retryDelaysMs[failures - 1] ?? this.#failedRetryMs);
    this.#retries.set(captureId, { failures, dueAt: this.#clock().getTime() + delayMs });
    return failures;
  }

  #schedule(delayMs: number): void {
    if (this.#stopped) return;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#run(), delayMs);
  }

  async #run(): Promise<void> {
    this.#timer = null;
    if (this.#pass) {
      this.#again = true;
      return;
    }
    let faulted = false;
    this.#pass = this.runDue().catch((error: unknown) => {
      faulted = true;
      this.#log.error('Transcription stopped short, and will carry on later:', error);
    });
    await this.#pass;
    this.#pass = null;
    if (this.#again) {
      this.#again = false;
      return this.#schedule(0);
    }
    const now = this.#clock().getTime();
    // After a fault (the database being unavailable, say), a retry that was already due waits a while too.
    const next = Math.min(...[...this.#retries.values()].map((retry) => retry.dueAt), now + pollMs);
    this.#schedule(Math.max(faulted ? faultDelayMs : 0, next - now));
  }
}
