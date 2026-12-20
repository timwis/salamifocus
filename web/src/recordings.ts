import { useQuery } from '@powersync/react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { authorisedFetch } from './powersync.ts';

/** A voice capture's recording, and whether the server has all of it yet. */
export interface VoiceRecording {
  captureId: string;
  arrived: boolean;
}

/** The recording of each voice capture, by task. */
export function useVoiceRecordings(): Map<string, VoiceRecording> {
  const { data } = useQuery<{ task_id: string; id: string; arrived: number }>(
    `SELECT c.task_id, c.id, r.id IS NOT NULL AS arrived
     FROM captures c LEFT JOIN recordings r ON r.id = c.id
     WHERE c.recording_type IS NOT NULL`,
  );
  return useMemo(() => new Map(data.map((row) => [row.task_id, { captureId: row.id, arrived: Boolean(row.arrived) }])), [data]);
}

const loaded = new Map<string, Promise<string>>();

/** An address the browser can play a recording from. A recording never changes, so each is fetched once. */
export function recordingUrl(captureId: string): Promise<string> {
  let url = loaded.get(captureId);
  if (!url) {
    url = authorisedFetch(`/api/recordings/${captureId}`).then(async (response) => URL.createObjectURL(await response.blob()));
    // Tried again next time, for example once back online.
    url.catch(() => loaded.delete(captureId));
    loaded.set(captureId, url);
  }
  return url;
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

// The outline plays one recording at a time.
let player: HTMLAudioElement | null = null;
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
  publish({ playing: captureId, failed: null });
  try {
    const url = await recordingUrl(captureId);
    // Stopped, or another chosen, while it loaded.
    if (state.playing !== captureId) return;
    const audio = new Audio(url);
    player = audio;
    audio.onended = () => {
      if (player === audio) stopPlayback();
    };
    await audio.play();
  } catch {
    if (state.playing !== captureId) return;
    player = null;
    publish({ playing: null, failed: captureId });
  }
}

/** Stops a recording if it is the one playing. */
export function stopPlayingRecording(captureId: string): void {
  if (state.playing === captureId) stopPlayback();
}

export function stopPlayback(): void {
  player?.pause();
  player = null;
  if (state.playing) publish({ ...state, playing: null });
}
