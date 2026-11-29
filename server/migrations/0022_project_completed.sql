-- When a project was completed. Its unfinished tasks are completed with it. A
-- single-action list holds standalone tasks with no shared outcome, so it is
-- never completed.
ALTER TABLE projects ADD COLUMN completed_at timestamptz;
ALTER TABLE projects ADD CONSTRAINT projects_completed_or_dropped CHECK (completed_at IS NULL OR dropped_at IS NULL);
ALTER TABLE projects ADD CONSTRAINT projects_single_actions_never_completed CHECK (completed_at IS NULL OR kind <> 'single_actions');
