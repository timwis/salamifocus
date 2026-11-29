-- When a task was dropped: decided against, without being done. Tasks beneath a
-- dropped one count as dropped too, without a date of their own, so restoring it
-- brings them back as they were.
ALTER TABLE tasks ADD COLUMN dropped_at timestamptz;
ALTER TABLE tasks ADD CONSTRAINT tasks_completed_or_dropped CHECK (completed_at IS NULL OR dropped_at IS NULL);
