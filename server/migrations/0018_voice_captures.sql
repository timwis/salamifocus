-- A voice capture has no typed text: what was said is in a recording, kept
-- under the capture's id, and the row says what type of audio it is.
ALTER TABLE captures ALTER COLUMN text DROP NOT NULL;
ALTER TABLE captures ADD COLUMN recording_type text;
ALTER TABLE captures ADD CONSTRAINT captures_text_or_recording CHECK (num_nonnulls(text, recording_type) = 1);
