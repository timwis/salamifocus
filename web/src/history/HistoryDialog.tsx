import { useQuery, useStatus } from '@powersync/react';
import { describeActor, describeChanges, describeMoment, summariseEntry, type HistoryDetail, type HistoryEntry } from '@salamifocus/domain';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { useModal } from '../modal.ts';
import { CapturedByVoice } from '../outline/TaskEditor.tsx';
import { authorisedFetch } from '../powersync.ts';
import { voiceRecordingColumns, voiceRecordingFrom, voiceRecordingJoins, type VoiceRecordingRow } from '../recordings.ts';

const ShowHistory = createContext<(itemId: string) => void>(() => {});
/** Given by the Shell, which puts focus back once the history is closed. */
export const ShowHistoryProvider = ShowHistory.Provider;

/** Opens the history of an item by its id. */
export const useShowHistory = () => useContext(ShowHistory);

/**
 * Where an item came from and what has happened to it since: its original capture, which is on this device, then
 * every change, which only the server has.
 */
export function HistoryDialog({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const dialog = useModal();
  const body = useRef<HTMLDivElement>(null);
  const { data: named } = useQuery<{ name: string }>(
    `SELECT title AS name FROM tasks WHERE id = ? UNION ALL SELECT name FROM projects WHERE id = ?
     UNION ALL SELECT name FROM folders WHERE id = ? UNION ALL SELECT name FROM tags WHERE id = ?`,
    [itemId, itemId, itemId, itemId],
  );
  const name = named[0]?.name;

  useEffect(() => {
    // So that the arrow and page keys scroll it.
    body.current?.focus();
  }, []);

  return (
    <dialog ref={dialog} className="history" aria-labelledby="history-heading" onClose={onClose} onKeyDown={(event) => event.stopPropagation()}>
      <div className="history-top">
        <h2 id="history-heading">{name === undefined ? 'History' : `History of “${name}”`}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>
          Done
        </button>
      </div>
      <div ref={body} className="history-body" role="group" aria-labelledby="history-heading" tabIndex={0}>
        <OriginalCapture taskId={itemId} />
        <Changes itemId={itemId} />
      </div>
    </dialog>
  );
}

/** What was typed, exactly, or what was said and its recording. Nothing for an item that was not captured. */
function OriginalCapture({ taskId }: { taskId: string }) {
  const now = new Date();
  const { data } = useQuery<VoiceRecordingRow & { text: string | null; recording_type: string | null; captured_at: string }>(
    `SELECT c.text, c.recording_type, c.captured_at, ${voiceRecordingColumns} FROM captures c ${voiceRecordingJoins} WHERE c.task_id = ?`,
    [taskId],
  );
  const [capture] = data;
  if (!capture) return null;
  return (
    <section aria-labelledby="history-capture">
      <h3 id="history-capture">Original capture</h3>
      {capture.recording_type ? <CapturedByVoice recording={voiceRecordingFrom(capture)} /> : <blockquote>{capture.text}</blockquote>}
      <p className="hint">{describeMoment(capture.captured_at, now)}</p>
    </section>
  );
}

/** An item's changes from the server, asked for again whenever this device syncs, which is when they can have changed. */
function useChanges(itemId: string): { entries: HistoryEntry[] | null; failed: boolean } {
  const { connected, lastSyncedAt } = useStatus();
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    authorisedFetch(`/api/history/${itemId}`)
      .then((response) => response.json() as Promise<{ entries: HistoryEntry[] }>)
      .then(
        (history) => {
          if (!current) return;
          setEntries(history.entries);
          setFailed(false);
        },
        () => current && setFailed(true),
      );
    return () => {
      current = false;
    };
  }, [itemId, connected, lastSyncedAt?.getTime()]);
  return { entries, failed };
}

function Changes({ itemId }: { itemId: string }) {
  const { entries, failed } = useChanges(itemId);
  const { data: waiting } = useQuery('SELECT 1 FROM ps_crud WHERE instr(data, ?) LIMIT 1', [itemId]);
  return (
    <section aria-labelledby="history-changes">
      <h3 id="history-changes">Changes</h3>
      {entries && entries.length > 0 && (
        <ol>
          {entries.map((entry) => (
            <Entry key={entry.opId} itemId={itemId} entry={entry} />
          ))}
        </ol>
      )}
      <p role="status" className="hint">
        {entries === null && (failed ? 'The list of changes is kept on the server, which cannot be reached at the moment.' : 'Loading…')}
        {entries !== null && waiting.length > 0 && 'Changes still waiting to upload are not listed yet.'}
        {entries?.length === 0 && waiting.length === 0 && 'No changes recorded.'}
      </p>
    </section>
  );
}

function Entry({ itemId, entry }: { itemId: string; entry: HistoryEntry }) {
  const now = new Date();
  // Made offline: it is listed where it was applied, which can be after changes made later than it.
  const late = Date.parse(entry.recordedAt) - Date.parse(entry.performedAt) > 60_000;
  return (
    <li>
      <p>
        <strong>{summariseEntry(itemId, entry)}</strong>{' '}
        <span className="hint">
          {describeActor(entry)} · <time dateTime={entry.performedAt}>{describeMoment(entry.performedAt, now)}</time>
          {late && ` · reached the server ${describeMoment(entry.recordedAt, now)}`}
        </span>
      </p>
      <Details details={describeChanges(entry, now)} />
    </li>
  );
}

/** What each value was and became. */
export function Details({ details }: { details: HistoryDetail[] }) {
  return (
    <dl>
      {details.map(({ label, before, after }, index) => (
        <div key={index}>
          <dt>{label}</dt>
          <dd>
            {before !== undefined && (
              <>
                <del>{before}</del>
                {' → '}
              </>
            )}
            <ins>{after}</ins>
          </dd>
        </div>
      ))}
    </dl>
  );
}
