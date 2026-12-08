-- New active incidents carry a structured browser observation and server-owned reason.
ALTER TABLE exam_integrity_incidents
  DROP CONSTRAINT exam_integrity_incidents_event_type_check,
  ADD COLUMN reason TEXT,
  ADD CONSTRAINT exam_integrity_incident_event_type CHECK (event_type IN
    ('fullscreen_exit', 'hidden', 'clipboard', 'copy', 'cut', 'paste', 'connection_interruption', 'deadline')),
  ADD CONSTRAINT exam_integrity_incident_browser_details CHECK (
    event_type NOT IN ('fullscreen_exit', 'hidden', 'copy', 'cut', 'paste') OR (
      classification = 'client_observation' AND action = 'finalized'
      AND client_event_id IS NOT NULL AND reason IS NOT NULL AND length(reason) BETWEEN 1 AND 200
    )
  ) NOT VALID;

INSERT INTO schema_migrations (version) VALUES ('005_exam_integrity');
