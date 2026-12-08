-- Milestone 9.9.3. Migration 002 created empty attempt tables and had no start path.
ALTER TABLE exam_attempts
  ADD COLUMN start_key UUID NOT NULL,
  ADD COLUMN writer_token_hash TEXT NOT NULL CHECK (writer_token_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT exam_attempt_start_key UNIQUE (participation_id, start_key);

ALTER TABLE exam_participation_consents
  ADD COLUMN classroom_id TEXT NOT NULL REFERENCES classrooms(id);

CREATE FUNCTION protect_exam_participation_classroom() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.classroom_id IS DISTINCT FROM OLD.classroom_id AND (
    EXISTS (SELECT FROM exam_attempts WHERE participation_id = OLD.id)
    OR EXISTS (SELECT FROM exam_participation_consents
               WHERE participation_id = OLD.id AND withdrawn_at IS NULL)
  ) THEN
    RAISE EXCEPTION 'The examination participation classroom is already bound' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER exam_participation_classroom_bound BEFORE UPDATE OF classroom_id ON exam_participations
FOR EACH ROW EXECUTE FUNCTION protect_exam_participation_classroom();

INSERT INTO schema_migrations (version) VALUES ('003_exam_attempt_foundations');
