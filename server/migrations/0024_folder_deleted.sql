-- When a folder was deleted. Only an empty folder can be: one with nothing in it
-- but folders and projects themselves deleted. It is kept for history.
ALTER TABLE folders ADD COLUMN deleted_at timestamptz;
