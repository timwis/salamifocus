-- What a voice capture's recording was heard to say: its original transcript.
-- Like a typed capture's text, it is never changed once recorded, however the
-- task is reworded. Until then, a row with a failure says transcription has
-- been tried and has failed, and is still being retried, less often. A voice
-- capture without a row has not been transcribed yet.
CREATE TABLE transcriptions (
  id uuid PRIMARY KEY REFERENCES captures (id),
  -- Empty when nothing was heard.
  text text,
  transcribed_at timestamptz,
  failure text,
  failed_at timestamptz,
  CONSTRAINT transcriptions_text_or_failure CHECK (
    (text IS NULL) = (transcribed_at IS NULL)
    AND (failure IS NULL) = (failed_at IS NULL)
    AND (text IS NULL) <> (failure IS NULL)
  )
);

ALTER PUBLICATION powersync ADD TABLE transcriptions;
