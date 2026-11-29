import { openCondition, presentCondition, type Unavailable } from './availability.ts';
import { isOpenProject, type ProjectStatus } from './organisation.ts';

// How much of the system a view shows. Projects, Tags, Flagged and Agendas let
// the user choose; Flagged defaults to Available and the others to Remaining.

export const Visibility = {
  /** Only tasks that can be worked on now. */
  available: 'available',
  /** Every unfinished task not dropped, whatever holds it back. */
  remaining: 'remaining',
  /** Completed and dropped tasks as well. */
  everything: 'everything',
} as const;

export type Visibility = (typeof Visibility)[keyof typeof Visibility];

export const visibilities: readonly Visibility[] = [Visibility.available, Visibility.remaining, Visibility.everything];

export function isVisibility(value: unknown): value is Visibility {
  return visibilities.includes(value as Visibility);
}

/** Whether a task, unavailable for these reasons (see `unavailability`), is shown under a visibility. */
export function shownUnder(visibility: Visibility, unavailable: readonly Unavailable[]): boolean {
  if (visibility === Visibility.available) return unavailable.length === 0;
  if (visibility === Visibility.remaining) return !unavailable.includes('completed') && !unavailable.includes('dropped');
  return true;
}

/** SQL limiting tasks (aliased `t`) to work still to do, or under Everything to any not deleted. */
export const visibilityCondition = (visibility: Visibility): string => (visibility === Visibility.everything ? presentCondition : openCondition);

/** Whether a project or single-action list with this status is shown under a visibility. */
export const projectShownUnder = (visibility: Visibility, status: ProjectStatus): boolean => visibility === Visibility.everything || isOpenProject(status);
