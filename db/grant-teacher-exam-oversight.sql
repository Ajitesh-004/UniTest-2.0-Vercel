-- Apply after 007 and the earlier examination grants. The owner manages all DDL.
BEGIN;
GRANT SELECT, INSERT ON TABLE exam_assignment_actions, exam_incident_reviews TO :"runtime_role";
COMMIT;
