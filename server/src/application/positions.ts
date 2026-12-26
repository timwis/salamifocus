import { positionBetween } from '@salamifocus/domain';
import type { Row } from './mutations.ts';

/** A position between that of one sibling and the next, or after them all. */
export function positionAfter(siblings: readonly Row[], position: string | null): string {
  const positions = siblings.flatMap((t) => (t.position === null ? [] : [t.position as string])).sort();
  if (position === null) return positionBetween(positions.at(-1) ?? null, null);
  return positionBetween(position, positions.find((p) => p > position) ?? null);
}
