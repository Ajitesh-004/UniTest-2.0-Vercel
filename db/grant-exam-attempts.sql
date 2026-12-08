-- psql -v runtime_role=YOUR_EXISTING_RESTRICTED_ROLE -f db/grant-exam-attempts.sql
-- Apply after migration 003 and the publication grants. Retain existing enrollment access.
BEGIN;
GRANT SELECT ON TABLE exam_participations, exam_participation_consents, exam_attempts, exam_answers TO :"runtime_role";
GRANT INSERT ON TABLE exam_participations, exam_participation_consents, exam_attempts, exam_answers TO :"runtime_role";
GRANT UPDATE (classroom_id) ON exam_participations TO :"runtime_role";
GRANT UPDATE (withdrawn_at) ON exam_participation_consents TO :"runtime_role";
GRANT UPDATE (lease_epoch, writer_token_hash, answer_revision) ON exam_attempts TO :"runtime_role";
GRANT UPDATE (revision, value, updated_at) ON exam_answers TO :"runtime_role";
COMMIT;
