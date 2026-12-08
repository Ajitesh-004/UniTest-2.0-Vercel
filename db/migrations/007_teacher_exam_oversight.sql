CREATE TABLE exam_assignment_actions (
  id UUID PRIMARY KEY,
  assignment_id UUID NOT NULL,
  teacher_id TEXT NOT NULL,
  request_key UUID NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('close','cancel','archive')),
  previous_state TEXT NOT NULL,
  new_state TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  UNIQUE (assignment_id, request_key),
  FOREIGN KEY (assignment_id, teacher_id) REFERENCES classroom_assignments(id, teacher_id),
  CHECK ((action = 'close' AND previous_state = 'published' AND new_state = 'closed')
      OR (action = 'cancel' AND previous_state = 'published' AND new_state = 'cancelled')
      OR (action = 'archive' AND previous_state IN ('closed','cancelled') AND new_state = 'archived'))
);

CREATE TABLE exam_incident_reviews (
  id UUID PRIMARY KEY,
  incident_id UUID NOT NULL REFERENCES exam_integrity_incidents(id),
  teacher_id TEXT NOT NULL REFERENCES users(uid),
  request_key UUID NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN
    ('pending','accidental','technical','insufficient_evidence','teacher_confirmed_misconduct')),
  remarks TEXT CHECK (length(remarks) <= 1000),
  recorded_at TIMESTAMPTZ NOT NULL,
  UNIQUE (incident_id, request_key)
);
CREATE INDEX idx_exam_incident_reviews_time ON exam_incident_reviews (incident_id, recorded_at DESC, id DESC);
CREATE INDEX idx_exam_attempt_participation_consent ON exam_attempts (participation_id, consent_id, attempt_number DESC);
CREATE INDEX idx_exam_actions_time ON exam_assignment_actions (assignment_id, recorded_at DESC, id DESC);
CREATE INDEX idx_classroom_practice_history ON assessment_results
  (owner_user_id, (data #>> '{classroomContext,classroomId}'), submitted_at DESC, id DESC)
  WHERE shared_with_classroom AND NOT is_preview;

INSERT INTO schema_migrations (version) VALUES ('007_teacher_exam_oversight');
