-- Classroom examinations are isolated from student practice and its result APIs.
CREATE UNIQUE INDEX IF NOT EXISTS idx_classrooms_id_teacher ON classrooms (id, teacher_id);

CREATE TABLE exam_disclosure_groups (
  id UUID PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES users(uid),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  authorization_cap_at TIMESTAMPTZ NOT NULL,
  sealed_at TIMESTAMPTZ,
  first_disclosed_at TIMESTAMPTZ,
  UNIQUE (id, teacher_id),
  CHECK (authorization_cap_at > created_at),
  CHECK (sealed_at IS NULL OR sealed_at >= created_at),
  CHECK (first_disclosed_at IS NULL OR (sealed_at IS NOT NULL AND first_disclosed_at >= sealed_at))
);

CREATE TABLE exam_paper_identities (
  teacher_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('lineage', 'content', 'question')),
  identity TEXT NOT NULL CHECK (length(identity) BETWEEN 1 AND 200),
  group_id UUID NOT NULL,
  PRIMARY KEY (teacher_id, kind, identity),
  FOREIGN KEY (group_id, teacher_id) REFERENCES exam_disclosure_groups(id, teacher_id)
);
CREATE INDEX idx_exam_identities_group ON exam_paper_identities (group_id);

CREATE FUNCTION protect_exam_disclosure_group() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.teacher_id, NEW.created_at, NEW.authorization_cap_at)
     IS DISTINCT FROM (OLD.id, OLD.teacher_id, OLD.created_at, OLD.authorization_cap_at)
     OR (OLD.sealed_at IS NOT NULL AND NEW.sealed_at IS DISTINCT FROM OLD.sealed_at)
     OR (OLD.first_disclosed_at IS NOT NULL AND NEW.first_disclosed_at IS DISTINCT FROM OLD.first_disclosed_at) THEN
    RAISE EXCEPTION 'Exam disclosure history is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER exam_disclosure_group_monotonic BEFORE UPDATE ON exam_disclosure_groups
FOR EACH ROW EXECUTE FUNCTION protect_exam_disclosure_group();

CREATE TABLE exam_paper_snapshots (
  id UUID PRIMARY KEY,
  group_id UUID NOT NULL,
  teacher_id TEXT NOT NULL,
  source_paper_id TEXT NOT NULL,
  source_revision TEXT NOT NULL CHECK (source_revision ~ '^[0-9a-f]{64}$'),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  content JSONB NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  question_count INTEGER NOT NULL CHECK (question_count > 0),
  max_marks NUMERIC NOT NULL CHECK (max_marks > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, teacher_id),
  UNIQUE (teacher_id, source_paper_id, source_revision),
  FOREIGN KEY (group_id, teacher_id) REFERENCES exam_disclosure_groups(id, teacher_id)
);
CREATE INDEX idx_exam_snapshots_group ON exam_paper_snapshots (group_id);

CREATE FUNCTION prevent_exam_snapshot_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Published exam snapshots are immutable' USING ERRCODE = '55000';
END;
$$;
CREATE TRIGGER exam_snapshot_immutable BEFORE UPDATE ON exam_paper_snapshots
FOR EACH ROW EXECUTE FUNCTION prevent_exam_snapshot_change();

CREATE TABLE classroom_assignments (
  id UUID PRIMARY KEY,
  snapshot_id UUID NOT NULL,
  teacher_id TEXT NOT NULL,
  publication_key UUID NOT NULL,
  publication_hash TEXT NOT NULL CHECK (publication_hash ~ '^[0-9a-f]{64}$'),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description TEXT NOT NULL CHECK (length(description) <= 1000),
  instructions TEXT NOT NULL CHECK (length(instructions) <= 4000),
  available_at TIMESTAMPTZ NOT NULL,
  closes_at TIMESTAMPTZ NOT NULL,
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds BETWEEN 60 AND 14400),
  max_attempts SMALLINT NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 5),
  state TEXT NOT NULL DEFAULT 'published' CHECK (state IN ('published', 'cancelled', 'closed', 'archived')),
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  UNIQUE (teacher_id, publication_key),
  UNIQUE (id, teacher_id),
  UNIQUE (id, snapshot_id),
  FOREIGN KEY (snapshot_id, teacher_id) REFERENCES exam_paper_snapshots(id, teacher_id),
  CHECK (available_at < closes_at AND closes_at > published_at),
  CHECK (duration_seconds <= extract(epoch FROM closes_at - available_at)),
  CHECK ((state = 'archived') = (archived_at IS NOT NULL)),
  CHECK ((state = 'published') = (closed_at IS NULL)),
  CHECK (closed_at IS NULL OR closed_at >= published_at),
  CHECK (archived_at IS NULL OR archived_at >= closed_at)
);
CREATE INDEX idx_exam_assignments_teacher ON classroom_assignments (teacher_id, published_at DESC, id DESC);
CREATE INDEX idx_exam_assignments_due ON classroom_assignments (closes_at) WHERE state = 'published';
CREATE INDEX idx_exam_assignments_snapshot ON classroom_assignments (snapshot_id);

CREATE FUNCTION protect_published_assignment() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['state', 'closed_at', 'archived_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['state', 'closed_at', 'archived_at'])
     OR (OLD.closed_at IS NOT NULL AND NEW.closed_at IS DISTINCT FROM OLD.closed_at)
     OR (OLD.archived_at IS NOT NULL AND NEW.archived_at IS DISTINCT FROM OLD.archived_at)
     OR (NEW.state <> OLD.state AND NOT (
       (OLD.state = 'published' AND NEW.state IN ('closed', 'cancelled'))
       OR (OLD.state IN ('closed', 'cancelled') AND NEW.state = 'archived')
     )) THEN
    RAISE EXCEPTION 'Invalid published assignment change' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER classroom_assignment_published_immutable BEFORE UPDATE ON classroom_assignments
FOR EACH ROW EXECUTE FUNCTION protect_published_assignment();

CREATE TABLE classroom_assignment_targets (
  assignment_id UUID NOT NULL,
  classroom_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL,
  PRIMARY KEY (assignment_id, classroom_id),
  FOREIGN KEY (assignment_id, teacher_id) REFERENCES classroom_assignments(id, teacher_id),
  FOREIGN KEY (classroom_id, teacher_id) REFERENCES classrooms(id, teacher_id)
);
CREATE INDEX idx_exam_targets_classroom ON classroom_assignment_targets (classroom_id, assignment_id);

CREATE TABLE exam_participations (
  id UUID PRIMARY KEY,
  assignment_id UUID NOT NULL,
  classroom_id TEXT NOT NULL,
  student_id TEXT NOT NULL REFERENCES users(uid),
  UNIQUE (assignment_id, student_id),
  UNIQUE (id, assignment_id, student_id),
  FOREIGN KEY (assignment_id, classroom_id)
    REFERENCES classroom_assignment_targets(assignment_id, classroom_id)
);
CREATE INDEX idx_exam_participations_student ON exam_participations (student_id, assignment_id);

CREATE TABLE exam_participation_consents (
  id UUID PRIMARY KEY,
  participation_id UUID NOT NULL REFERENCES exam_participations(id),
  enrollment_instance_id TEXT NOT NULL,
  classroom_consent_id TEXT NOT NULL,
  exam_consent_policy_version INTEGER NOT NULL CHECK (exam_consent_policy_version > 0),
  rules_policy_version INTEGER NOT NULL CHECK (rules_policy_version > 0),
  acknowledged_at TIMESTAMPTZ NOT NULL,
  withdrawn_at TIMESTAMPTZ CHECK (withdrawn_at >= acknowledged_at),
  UNIQUE (id, participation_id)
);
CREATE UNIQUE INDEX idx_exam_consent_active ON exam_participation_consents (participation_id)
  WHERE withdrawn_at IS NULL;

CREATE TABLE exam_retake_grants (
  id UUID PRIMARY KEY,
  participation_id UUID NOT NULL,
  assignment_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  consent_id UUID NOT NULL,
  issued_by TEXT NOT NULL,
  extra_attempts SMALLINT NOT NULL CHECK (extra_attempts BETWEEN 1 AND 5),
  remaining_attempts SMALLINT NOT NULL CHECK (remaining_attempts BETWEEN 0 AND extra_attempts),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  remarks TEXT CHECK (length(remarks) <= 1000),
  valid_from TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > valid_from),
  revoked_at TIMESTAMPTZ CHECK (revoked_at >= valid_from),
  UNIQUE (id, participation_id, consent_id),
  FOREIGN KEY (participation_id, assignment_id, student_id)
    REFERENCES exam_participations(id, assignment_id, student_id),
  FOREIGN KEY (consent_id, participation_id) REFERENCES exam_participation_consents(id, participation_id),
  FOREIGN KEY (assignment_id, issued_by) REFERENCES classroom_assignments(id, teacher_id)
);
CREATE INDEX idx_exam_grants_available ON exam_retake_grants (participation_id, expires_at)
  WHERE revoked_at IS NULL AND remaining_attempts > 0;

CREATE TABLE exam_attempts (
  id UUID PRIMARY KEY,
  participation_id UUID NOT NULL,
  assignment_id UUID NOT NULL,
  student_id TEXT NOT NULL,
  snapshot_id UUID NOT NULL,
  consent_id UUID NOT NULL,
  retake_grant_id UUID,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  state TEXT NOT NULL CHECK (state IN ('in_progress', 'interrupted', 'finalized')),
  started_at TIMESTAMPTZ NOT NULL,
  deadline_at TIMESTAMPTZ NOT NULL CHECK (deadline_at > started_at),
  submitted_at TIMESTAMPTZ CHECK (submitted_at >= started_at),
  submission_reason TEXT CHECK (submission_reason IN
    ('normal', 'integrity', 'deadline', 'assignment_closed', 'interruption', 'enrollment_ended')),
  last_seen_at TIMESTAMPTZ NOT NULL CHECK (last_seen_at >= started_at),
  recovery_until TIMESTAMPTZ CHECK (recovery_until <= deadline_at),
  lease_epoch BIGINT NOT NULL DEFAULT 1 CHECK (lease_epoch > 0),
  answer_revision BIGINT NOT NULL DEFAULT 0 CHECK (answer_revision >= 0),
  UNIQUE (participation_id, attempt_number),
  FOREIGN KEY (participation_id, assignment_id, student_id)
    REFERENCES exam_participations(id, assignment_id, student_id),
  FOREIGN KEY (assignment_id, snapshot_id) REFERENCES classroom_assignments(id, snapshot_id),
  FOREIGN KEY (consent_id, participation_id) REFERENCES exam_participation_consents(id, participation_id),
  FOREIGN KEY (retake_grant_id, participation_id, consent_id)
    REFERENCES exam_retake_grants(id, participation_id, consent_id),
  CHECK ((state = 'finalized') = (submitted_at IS NOT NULL)),
  CHECK ((submitted_at IS NULL) = (submission_reason IS NULL)),
  CHECK (state <> 'interrupted' OR recovery_until IS NOT NULL)
);
CREATE UNIQUE INDEX idx_exam_attempt_active ON exam_attempts (student_id) WHERE state <> 'finalized';
CREATE INDEX idx_exam_attempt_deadline ON exam_attempts (deadline_at) WHERE state <> 'finalized';
CREATE INDEX idx_exam_attempt_recovery ON exam_attempts (recovery_until) WHERE state = 'interrupted';
CREATE INDEX idx_exam_attempt_assignment ON exam_attempts (assignment_id, started_at DESC, id DESC);

CREATE TABLE exam_answers (
  attempt_id UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK (revision > 0),
  value JSONB NOT NULL CHECK (jsonb_typeof(value) = 'object'),
  updated_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (attempt_id, question_id)
);
CREATE TABLE exam_answer_attachments (
  attempt_id UUID NOT NULL,
  question_id TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  content BYTEA NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152),
  PRIMARY KEY (attempt_id, question_id),
  FOREIGN KEY (attempt_id, question_id) REFERENCES exam_answers(attempt_id, question_id) ON DELETE CASCADE
);

CREATE TABLE exam_integrity_incidents (
  id UUID PRIMARY KEY,
  attempt_id UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  client_event_id UUID,
  event_type TEXT NOT NULL CHECK (event_type IN ('fullscreen_exit', 'hidden', 'clipboard', 'connection_interruption', 'deadline')),
  classification TEXT NOT NULL CHECK (classification IN ('client_observation', 'technical_interruption', 'server_deadline')),
  recorded_at TIMESTAMPTZ NOT NULL,
  client_reported_at TIMESTAMPTZ,
  elapsed_seconds INTEGER NOT NULL CHECK (elapsed_seconds >= 0),
  saved_answer_count INTEGER NOT NULL CHECK (saved_answer_count >= 0),
  action TEXT NOT NULL CHECK (action IN ('recorded', 'interrupted', 'finalized')),
  UNIQUE (attempt_id, client_event_id)
);
CREATE INDEX idx_exam_incidents_attempt ON exam_integrity_incidents (attempt_id, recorded_at DESC);
CREATE UNIQUE INDEX idx_exam_incident_finalized ON exam_integrity_incidents (attempt_id) WHERE action = 'finalized';

CREATE TABLE exam_grading_jobs (
  attempt_id UUID PRIMARY KEY REFERENCES exam_attempts(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'retry', 'graded', 'needs_review')),
  run_count INTEGER NOT NULL DEFAULT 0 CHECK (run_count >= 0),
  next_run_at TIMESTAMPTZ NOT NULL,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  failure_code TEXT,
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((state = 'running') = (lease_token IS NOT NULL))
);
CREATE INDEX idx_exam_grading_due ON exam_grading_jobs (next_run_at) WHERE state IN ('queued', 'retry');
CREATE INDEX idx_exam_grading_stale ON exam_grading_jobs (lease_expires_at) WHERE state = 'running';

CREATE TABLE exam_results (
  attempt_id UUID PRIMARY KEY REFERENCES exam_attempts(id) ON DELETE CASCADE,
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  grading_payload JSONB NOT NULL CHECK (jsonb_typeof(grading_payload) = 'object'),
  graded_at TIMESTAMPTZ NOT NULL,
  released_at TIMESTAMPTZ CHECK (released_at >= graded_at),
  learning_projected_at TIMESTAMPTZ CHECK (released_at IS NOT NULL AND learning_projected_at >= released_at)
);

INSERT INTO schema_migrations (version) VALUES ('002_classroom_exams');
