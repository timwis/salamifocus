-- When a task was deleted. Deleted tasks are kept, so they can be recovered from
-- history, but no view shows them. Deleting a task deletes everything beneath it.
ALTER TABLE tasks ADD COLUMN deleted_at timestamptz;
