-- Apply after migrations 001–008. Supply a new dedicated login with no role memberships.
BEGIN;
GRANT USAGE ON SCHEMA public TO :"worker_role";
GRANT SELECT ON schema_migrations, classroom_assignments, exam_attempts, exam_paper_snapshots,
  exam_answers, exam_answer_attachments, exam_grading_jobs, exam_results, exam_interruptions,
  exam_learning_projections TO :"worker_role";
GRANT UPDATE (state, submitted_at, submission_reason, recovery_until) ON exam_attempts TO :"worker_role";
GRANT INSERT ON exam_interruptions, exam_grading_jobs, exam_results, exam_learning_projections TO :"worker_role";
GRANT UPDATE (state, run_count, next_run_at, lease_token, lease_expires_at, failure_code) ON exam_grading_jobs TO :"worker_role";
GRANT UPDATE (projection_failed_at, learning_projected_at) ON exam_results TO :"worker_role";
GRANT UPDATE (attempt_id, attempt_number, evidence, projected_at) ON exam_learning_projections TO :"worker_role";
COMMIT;
