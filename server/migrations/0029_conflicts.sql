-- Edits that met something done on another device and could not simply both
-- stand, such as two different titles for one task. Each is listed on the
-- desktop until the user has dealt with it, which sets resolved_at. The kinds
-- and what details holds are in domain/src/conflicts.ts.
CREATE TABLE conflicts (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  -- The item it is about.
  entity text NOT NULL,
  entity_id uuid NOT NULL,
  details jsonb NOT NULL,
  raised_at timestamptz NOT NULL,
  resolved_at timestamptz
);

CREATE INDEX conflicts_unresolved ON conflicts (entity_id) WHERE resolved_at IS NULL;

ALTER PUBLICATION powersync ADD TABLE conflicts;
