import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { isMac } from './platform.ts';

/** Among an item's siblings, or in or out a level. */
export type Direction = 'up' | 'down' | 'in' | 'out';

// Alt+← and Alt+→ are Back and Forward in browsers on Linux, so they are left alone there.
const withAlt: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ...(isMac ? { ArrowRight: 'in', ArrowLeft: 'out' } : {}) };

/** The direction a key press moves the current item in, or null when it is not a key for moving. */
export function directionOf(event: KeyboardEvent): Direction | null {
  if (event.ctrlKey || event.metaKey) return null;
  // Some keyboards type the brackets with Alt.
  if (event.key === ']') return 'in';
  if (event.key === '[') return 'out';
  return event.altKey ? (withAlt[event.key] ?? null) : null;
}

/**
 * Moves rows a step at a time from the keyboard. Each step is worked out from what is on screen, so one asked for
 * before the last has shown up there waits for it; otherwise quick presses would all start from the same place.
 * `placeOf` describes where an item is, or answers null when it is gone. `step` answers null when there is nowhere to go.
 */
export function useMoves(placeOf: (id: string) => string | null, step: (id: string, direction: Direction) => Promise<void> | null) {
  const waiting = useRef<{ id: string; direction: Direction }[]>([]);
  const moving = useRef<{ id: string; from: string } | null>(null);

  function next() {
    while (!moving.current) {
      const asked = waiting.current.shift();
      if (!asked) return;
      const from = placeOf(asked.id);
      const written = from === null ? null : step(asked.id, asked.direction);
      if (from === null || !written) continue;
      const move = { id: asked.id, from };
      moving.current = move;
      // A move that never shows (it failed, or a sync undid it at once) must not hold up later ones.
      void written.finally(() =>
        setTimeout(() => {
          if (moving.current !== move) return;
          moving.current = null;
          waiting.current = [];
        }, 1000),
      );
    }
  }

  useLayoutEffect(() => {
    if (moving.current && placeOf(moving.current.id) === moving.current.from) return;
    moving.current = null;
    next();
  });

  return (id: string, direction: Direction, held: boolean) => {
    // A held key goes only as fast as its moves show, rather than carrying on after it is let go.
    if (held && moving.current) return;
    waiting.current.push({ id, direction });
    next();
  };
}
