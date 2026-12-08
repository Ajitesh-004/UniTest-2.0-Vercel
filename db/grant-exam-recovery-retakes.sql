-- Apply after 006 and the preceding examination grants.
BEGIN;
GRANT UPDATE (last_seen_at, recovery_until, recovery_count) ON exam_attempts TO :"runtime_role";
GRANT SELECT, INSERT ON exam_interruptions TO :"runtime_role";
GRANT UPDATE (recovered_at) ON exam_interruptions TO :"runtime_role";
GRANT SELECT ON exam_answer_attachments TO :"runtime_role";
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON exam_answer_attachments FROM :"runtime_role";
REVOKE UPDATE (mime_type, content) ON exam_answer_attachments FROM :"runtime_role";
GRANT INSERT ON exam_retake_grants TO :"runtime_role";
GRANT UPDATE (remaining_attempts, revoked_at) ON exam_retake_grants TO :"runtime_role";
COMMIT;
