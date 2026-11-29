-- When a tag was deleted. Its links to tasks are removed, as when a tag is
-- taken off a task, and the tag itself is kept for history.
ALTER TABLE tags ADD COLUMN deleted_at timestamptz;
