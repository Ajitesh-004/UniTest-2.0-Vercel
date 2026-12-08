ALTER TABLE exam_grading_jobs ADD COLUMN teacher_retry_cycles SMALLINT NOT NULL DEFAULT 0
  CHECK (teacher_retry_cycles BETWEEN 0 AND 2);

CREATE TABLE exam_grading_recoveries (
  attempt_id UUID NOT NULL REFERENCES exam_grading_jobs(attempt_id),
  request_key UUID NOT NULL,
  teacher_id TEXT NOT NULL REFERENCES users(uid),
  cycle SMALLINT NOT NULL CHECK (cycle BETWEEN 1 AND 2),
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  requested_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (attempt_id, request_key),
  UNIQUE (attempt_id, cycle)
);

ALTER TABLE exam_results ADD COLUMN projection_failed_at TIMESTAMPTZ
  CHECK (projection_failed_at IS NULL OR (released_at IS NOT NULL AND projection_failed_at >= released_at
    AND learning_projected_at IS NULL));
CREATE INDEX idx_exam_results_projection_ready ON exam_results (released_at, attempt_id)
  WHERE released_at IS NOT NULL AND learning_projected_at IS NULL AND projection_failed_at IS NULL;

INSERT INTO schema_migrations (version) VALUES ('008_exam_grading_recovery');
