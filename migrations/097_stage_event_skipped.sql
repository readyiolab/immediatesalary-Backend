-- Allow self-service intake to be recorded as a skipped Telecaller stage.

ALTER TABLE `tbl_application_stage_events`
  MODIFY COLUMN `event_type` ENUM(
    'entered',
    'exited',
    'assigned',
    'reassigned',
    'completed',
    'rejected',
    'skipped'
  ) NOT NULL;
