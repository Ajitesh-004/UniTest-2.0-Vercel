-- Apply after 005 and the publication, attempt and finalization grants.
-- The existing event and terminating-incident unique indexes are reused.
BEGIN;
GRANT SELECT, INSERT ON TABLE exam_integrity_incidents TO :"runtime_role";
COMMIT;
