-- Apply after migrations 002–004 and the publication/attempt grants.
BEGIN;
GRANT UPDATE (state, submitted_at, submission_reason) ON exam_attempts TO :"runtime_role";
GRANT SELECT ON exam_grading_jobs, exam_results, exam_retake_grants, exam_learning_projections TO :"runtime_role";
GRANT INSERT ON exam_grading_jobs, exam_results, exam_learning_projections TO :"runtime_role";
GRANT UPDATE (state, run_count, next_run_at, lease_token, lease_expires_at, failure_code) ON exam_grading_jobs TO :"runtime_role";
GRANT UPDATE (released_at, learning_projected_at) ON exam_results TO :"runtime_role";
GRANT UPDATE (attempt_id, attempt_number, evidence, projected_at) ON exam_learning_projections TO :"runtime_role";
COMMIT;
