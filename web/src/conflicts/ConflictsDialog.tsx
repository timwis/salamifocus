import { ConflictKind, describeConflict, type Conflict } from '@salamifocus/domain';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Details } from '../history/HistoryDialog.tsx';
import { useModal } from '../modal.ts';
import { useConflictCount, useConflicts } from './data.ts';
import { dismissConflict, restoreReplaced } from './writes.ts';

/** Says how many conflicts there are and opens them; nothing while there are none. */
export function ConflictsButton({ onOpen }: { onOpen: () => void }) {
  const count = useConflictCount();
  if (count === 0) return null;
  return (
    // Keeps focus where it is, so closing the dialog returns there.
    <button type="button" className="conflicts-button" tabIndex={-1} title="Conflicts (!)" aria-keyshortcuts="!" onMouseDown={(event) => event.preventDefault()} onClick={onOpen}>
      {count} {count === 1 ? 'conflict' : 'conflicts'}
    </button>
  );
}

/** The one way to undo what became of an edit, where there is one. */
const remedies: Record<string, { label: string; run: (conflict: Conflict) => Promise<unknown> }> = {
  [ConflictKind.overwritten]: { label: 'Restore what was replaced', run: restoreReplaced },
};

/** Changes that met something done on another device, each listed until the user has dealt with it. */
export function ConflictsDialog({ onHistory, onClose }: { onHistory: (itemId: string) => void; onClose: () => void }) {
  const dialog = useModal();
  const body = useRef<HTMLDivElement>(null);
  const { conflicts, names, loading } = useConflicts();
  const now = new Date();

  useEffect(() => {
    // So that the arrow and page keys scroll it.
    body.current?.focus();
  }, []);

  // Dealing with a conflict takes away the button that had focus; Tab then goes to the first of those left.
  useLayoutEffect(() => {
    if (dialog.current?.open && !dialog.current.contains(document.activeElement)) body.current?.focus();
  }, [conflicts.length]);

  return (
    <dialog ref={dialog} className="history" aria-labelledby="conflicts-heading" onClose={onClose} onKeyDown={(event) => event.stopPropagation()}>
      <div className="history-top">
        <h2 id="conflicts-heading">Conflicts</h2>
        <button type="button" onClick={() => dialog.current?.close()}>
          Done
        </button>
      </div>
      <div ref={body} className="history-body" role="group" aria-labelledby="conflicts-heading" tabIndex={0}>
        {!loading && (
          <ol aria-label="Conflicts">
            {conflicts.map((conflict) => {
              const { name, message, details } = describeConflict(conflict, names, now);
              const remedy = remedies[conflict.kind];
              return (
                <li key={conflict.id} aria-label={name}>
                  <p>
                    <strong>{name}</strong> <span className="hint">{message}</span>
                  </p>
                  <Details details={details} />
                  <div className="conflict-choices">
                    {remedy && (
                      <button type="button" onClick={() => void remedy.run(conflict)}>
                        {remedy.label}
                      </button>
                    )}
                    <button type="button" onClick={() => void dismissConflict(conflict)}>
                      Dismiss
                    </button>
                    {names[conflict.entityId] !== undefined && (
                      <button type="button" onClick={() => onHistory(conflict.entityId)}>
                        History
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        <p role="status" className="hint">
          {!loading && conflicts.length === 0 && 'There are no conflicts to deal with.'}
        </p>
      </div>
    </dialog>
  );
}
