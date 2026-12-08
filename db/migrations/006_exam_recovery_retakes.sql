ALTER TABLE exam_attempts
  ADD COLUMN recovery_count SMALLINT NOT NULL DEFAULT 0 CHECK (recovery_count BETWEEN 0 AND 2);

CREATE TABLE exam_interruptions (
  attempt_id UUID NOT NULL REFERENCES exam_attempts(id),
  lease_epoch BIGINT NOT NULL CHECK (lease_epoch > 0),
  last_contact_at TIMESTAMPTZ NOT NULL,
  interrupted_at TIMESTAMPTZ NOT NULL,
  recovery_cutoff TIMESTAMPTZ NOT NULL,
  recovered_at TIMESTAMPTZ,
  PRIMARY KEY (attempt_id, lease_epoch),
  CHECK (last_contact_at <= interrupted_at AND recovery_cutoff >= interrupted_at),
  CHECK (recovered_at IS NULL OR (recovered_at >= interrupted_at AND recovered_at < recovery_cutoff))
);

CREATE INDEX idx_exam_attempt_contact ON exam_attempts(last_seen_at) WHERE state <> 'finalized';

ALTER TABLE exam_retake_grants
  ADD COLUMN request_key UUID,
  ADD UNIQUE (issued_by, assignment_id, request_key);

CREATE FUNCTION protect_finalized_exam_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_state TEXT;
BEGIN
  SELECT state INTO current_state FROM exam_attempts
    WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.attempt_id ELSE NEW.attempt_id END FOR SHARE;
  IF current_state = 'finalized' THEN
    RAISE EXCEPTION 'Finalized examination attachments are immutable' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER exam_attachment_finalized_guard BEFORE INSERT OR UPDATE OR DELETE ON exam_answer_attachments
FOR EACH ROW EXECUTE FUNCTION protect_finalized_exam_attachment();

INSERT INTO schema_migrations (version) VALUES ('006_exam_recovery_retakes');
