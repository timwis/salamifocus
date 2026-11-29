-- When a project or single-action list was dropped. Its tasks count as dropped
-- while it is, without a date of their own, and come back as they were when it
-- is restored. A dropped one keeps its active or paused status for then.
ALTER TABLE projects ADD COLUMN dropped_at timestamptz;
