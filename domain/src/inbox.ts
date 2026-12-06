import { openCondition } from './availability.ts';
import { visibilityCondition, type Visibility } from './visibility.ts';

// Inbox is a view, not a place: an unfinished task is in it while it lacks a
// project (a single-action list counts) or lacks a tag, however it was
// created. Assigning only one leaves it there. Completed, dropped and deleted
// tasks never count as Inbox work, whatever they lack, though Everything
// shows the completed and dropped ones, so they can be found and brought back.

/** A task (aliased `t`) that still lacks a project or a tag. */
const unprocessed = '(t.project_id IS NULL OR NOT EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = t.id))';

/**
 * The Inbox rule as a condition over `tasks` aliased `t`, in SQL that both
 * Postgres and SQLite accept, so the server and the web client agree.
 * Android repeats it in its Inbox query.
 */
export const inboxCondition = `${openCondition} AND ${unprocessed}`;

/** What the Inbox shows under a visibility: under Everything, completed and dropped tasks lacking a project or tag too. */
export const inboxConditionFor = (visibility: Visibility): string => `${visibilityCondition(visibility)} AND ${unprocessed}`;
