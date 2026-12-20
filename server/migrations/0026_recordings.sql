-- A voice capture's recording, once the server holds all of it. The audio is a
-- file named after the capture; this row says that it arrived and what it is,
-- so every client can tell a recording that can be played from one still on
-- the phone.
CREATE TABLE recordings (
  id uuid PRIMARY KEY REFERENCES captures (id),
  size bigint NOT NULL,
  sha256 text NOT NULL,
  received_at timestamptz NOT NULL
);

ALTER PUBLICATION powersync ADD TABLE recordings;
