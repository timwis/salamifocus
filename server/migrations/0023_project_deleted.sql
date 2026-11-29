-- When a project or single-action list was deleted. It and its tasks are kept,
-- so they can be recovered from history, but no view shows them.
ALTER TABLE projects ADD COLUMN deleted_at timestamptz;
