-- Allow an unreleased grade to exist before its optional learning projection.
ALTER TABLE exam_results
  DROP CONSTRAINT exam_results_check1,
  ADD CONSTRAINT exam_results_projection_after_release CHECK (
    learning_projected_at IS NULL OR (released_at IS NOT NULL AND learning_projected_at >= released_at)
  );

ALTER TABLE exam_attempts
  DROP CONSTRAINT exam_attempts_submission_reason_check,
  ADD CONSTRAINT exam_attempts_finalization_reason CHECK (submission_reason IN
    ('normal', 'integrity', 'deadline', 'assignment_closed', 'interruption', 'enrollment_ended', 'administrative'));

CREATE TABLE exam_learning_projections (
  student_id TEXT NOT NULL REFERENCES users(uid),
  assignment_id UUID NOT NULL REFERENCES classroom_assignments(id),
  attempt_id UUID NOT NULL UNIQUE REFERENCES exam_results(attempt_id),
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  evidence JSONB NOT NULL CHECK (jsonb_typeof(evidence) = 'array'),
  projected_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (student_id, assignment_id)
);

CREATE INDEX idx_exam_results_unprojected ON exam_results (released_at, attempt_id)
  WHERE released_at IS NOT NULL AND learning_projected_at IS NULL;
CREATE INDEX idx_exam_assignments_group_lookup ON exam_paper_snapshots (group_id, id);
CREATE INDEX idx_exam_receipts_student ON exam_attempts (student_id, submitted_at DESC, id DESC)
  WHERE state = 'finalized';

CREATE FUNCTION protect_finalized_exam_answer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  current_state TEXT;
BEGIN
  SELECT state INTO current_state FROM exam_attempts WHERE id = NEW.attempt_id FOR SHARE;
  IF current_state = 'finalized' THEN
    RAISE EXCEPTION 'Finalized examination answers are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER exam_answer_finalized_guard BEFORE INSERT OR UPDATE ON exam_answers
FOR EACH ROW EXECUTE FUNCTION protect_finalized_exam_answer();

CREATE FUNCTION protect_finalized_exam_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state = 'finalized' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Finalized examination attempts are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER exam_attempt_finalized_guard BEFORE UPDATE ON exam_attempts
FOR EACH ROW EXECUTE FUNCTION protect_finalized_exam_attempt();

INSERT INTO schema_migrations (version) VALUES ('004_exam_finalization');
