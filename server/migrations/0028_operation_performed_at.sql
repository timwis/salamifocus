-- When the operation was performed on the client. An edit made offline is
-- recorded only once it uploads, which can be days later. Null for operations
-- recorded before clients said.
ALTER TABLE operations ADD COLUMN performed_at timestamptz;
