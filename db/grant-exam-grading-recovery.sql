-- Apply after migrations 001–008 and their runtime grants.
BEGIN;
GRANT SELECT, INSERT ON exam_grading_recoveries TO :"runtime_role";
GRANT UPDATE (teacher_retry_cycles) ON exam_grading_jobs TO :"runtime_role";
GRANT UPDATE (projection_failed_at) ON exam_results TO :"runtime_role";
COMMIT;
