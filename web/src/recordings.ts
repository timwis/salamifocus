import { normaliseTitle, titleFromTranscript } from '@salamifocus/domain';
import { useQuery } from '@powersync/react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { authorisedFetch } from './powersync.ts';

/** A voice capture's recording, whether the server has all of it yet, and what it was heard to say. */
export interface VoiceRecording {
  captureId: string;
  arrived: boolean;
  /** The original transcript, once there is one; empty when nothing was heard. */
  transcript: string | null;
  /** Why transcribing it has failed, while there is no transcript. */
  transcriptionFailure: string | null;
}

/** The columns a VoiceRecording is read from, for a capture `c` joined to its recording `r` and transcription `tr`. */
export const voiceRecordingColumns = 'c.id AS capture_id, r.id IS NOT NULL AS arrived, tr.text AS transcript, tr.failure AS transcription_failure';
export const voiceRecordingJoins = 'LEFT JOIN recordings r ON r.id = c.id LEFT JOIN transcriptions tr ON tr.id = c.id';

export interface VoiceRecordingRow {
  capture_id: string;
  arrived: number;
  transcript: string | null;
  transcription_failure: string | null;
}

export function voiceRecordingFrom(row: VoiceRecordingRow): VoiceRecording {
  return { captureId: row.capture_id, arrived: Boolean(row.arrived), transcript: row.transcript, transcriptionFailure: row.transcription_failure };
}

/** The recording of each voice capture, by task. */
export function useVoiceRecordings(): Map<string, VoiceRecording> {
  const { data } = useQuery<VoiceRecordingRow & { task_id: string }>(
    `SELECT c.task_id, ${voiceRecordingColumns} FROM captures c ${voiceRecordingJoins} WHERE c.recording_type IS NOT NULL`,
  );
  return useMemo(() => new Map(data.map((row) => [row.task_id, voiceRecordingFrom(row)])), [data]);
}

/**
 * Where transcribing a recording has got to, as shown beside a task with this title: the transcript itself only when
 * the title no longer says it.
 */
export type TranscriptState =
  | { kind: 'waiting' }
  | { kind: 'failed'; reason: string }
  | { kind: 'silent' }
  | { kind: 'reworded'; transcript: string }
  | { kind: 'title' };

export function transcriptState(recording: VoiceRecording, title: string): TranscriptState | null {
  if (!recording.arrived) return null;
  if (recording.transcript === null) {
    return recording.transcriptionFailure === null ? { kind: 'waiting' } : { kind: 'failed', reason: recording.transcriptionFailure };
  }
  const heard = titleFromTranscript(recording.transcript);
  if (heard === null) return { kind: 'silent' };
  return heard === normaliseTitle(title) ? { kind: 'title' } : { kind: 'reworded', transcript: recording.transcript };
}

const loaded = new Map<string, Promise<string>>();

/** An address the browser can play a recording from. A recording never changes, so each is fetched once. */
export function recordingUrl(captureId: string): Promise<string> {
  let url = loaded.get(captureId);
  if (!url) {
    url = authorisedFetch(`/api/recordings/${captureId}`).then(async (response) => dataUrl(await response.blob()));
    // Tried again next time, for example once back online.
    url.catch(() => loaded.delete(captureId));
    loaded.set(captureId, url);
  }
  return url;
}

// Not a blob: URL. Firefox never treats one as able to play through, so it waits 15 seconds before playing an AAC
// recording of about 3 to 5 seconds, for a sliver of audio past what it counts as loaded.
function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** A recording loaded for an audio element, or whether it could not be. */
export function useRecordingUrl(captureId: string | null): { url: string | null; failed: boolean } {
  const [result, setResult] = useState<{ captureId: string; url: string | null; failed: boolean } | null>(null);
  useEffect(() => {
    if (!captureId) return;
    let current = true;
    recordingUrl(captureId).then(
      (url) => current && setResult({ captureId, url, failed: false }),
      () => current && setResult({ captureId, url: null, failed: true }),
    );
    return () => {
      current = false;
    };
  }, [captureId]);
  return result && result.captureId === captureId ? result : { url: null, failed: false };
}

interface PlaybackState {
  /** The capture whose recording is playing, or loading to play. */
  playing: string | null;
  /** The capture whose recording last failed to play. */
  failed: string | null;
}

// The outline plays one recording at a time. Each start or stop counts as an attempt, so one that is still loading
// when it is stopped or started again never plays.
let player: HTMLAudioElement | null = null;
let attempt = 0;
let state: PlaybackState = { playing: null, failed: null };
const listeners = new Set<() => void>();

function publish(next: PlaybackState) {
  state = next;
  for (const listener of listeners) listener();
}

export function usePlayback(): PlaybackState {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => state);
}

/** Plays a recording, or stops it if it is the one playing. */
export async function togglePlayback(captureId: string): Promise<void> {
  if (state.playing === captureId) return stopPlayback();
  stopPlayback();
  const mine = ++attempt;
  publish({ playing: captureId, failed: null });
  try {
    const url = await recordingUrl(captureId);
    if (attempt !== mine) return;
    const audio = new Audio(url);
    player = audio;
    audio.onended = () => {
      if (player === audio) stopPlayback();
    };
    await audio.play();
  } catch {
    if (attempt !== mine) return;
    player = null;
    publish({ playing: null, failed: captureId });
  }
}

export function stopPlayback(): void {
  attempt++;
  player?.pause();
  player = null;
  if (state.playing) publish({ ...state, playing: null });
}
