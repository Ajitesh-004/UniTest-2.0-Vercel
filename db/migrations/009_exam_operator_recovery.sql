CREATE TABLE exam_operator_recoveries (
  attempt_id UUID PRIMARY KEY REFERENCES exam_grading_jobs(attempt_id),
  request_key UUID NOT NULL,
  operator_id TEXT NOT NULL REFERENCES users(uid),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  requested_at TIMESTAMPTZ NOT NULL
);

INSERT INTO schema_migrations (version) VALUES ('009_exam_operator_recovery');
