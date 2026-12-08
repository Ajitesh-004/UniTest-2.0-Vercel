-- Apply only after migration 009, to the existing restricted application role.
BEGIN;
GRANT SELECT, INSERT ON exam_operator_recoveries TO :"runtime_role";
COMMIT;
