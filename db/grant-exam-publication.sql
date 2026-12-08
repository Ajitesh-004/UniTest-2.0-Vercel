-- psql -v runtime_role=YOUR_EXISTING_RESTRICTED_ROLE -f db/grant-exam-publication.sql
-- Apply as the migration owner after 002. This grants only milestone 9.9.2 access.
BEGIN;
GRANT USAGE ON SCHEMA public TO :"runtime_role";
GRANT SELECT ON TABLE exam_disclosure_groups, exam_paper_identities,
  exam_paper_snapshots, classroom_assignments, classroom_assignment_targets TO :"runtime_role";
GRANT INSERT ON TABLE exam_disclosure_groups, exam_paper_identities,
  exam_paper_snapshots, classroom_assignments, classroom_assignment_targets TO :"runtime_role";
-- PostgreSQL row locks require UPDATE privilege. Published content and cutoff remain protected.
GRANT UPDATE (sealed_at, first_disclosed_at) ON exam_disclosure_groups TO :"runtime_role";
GRANT UPDATE (state, closed_at, archived_at) ON classroom_assignments TO :"runtime_role";
COMMIT;
