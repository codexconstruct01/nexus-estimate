-- Failed steps that were routed to an error branch (or marked continue-on-error) do not fail the run.
ALTER TABLE workflow_steps ADD COLUMN handled INTEGER NOT NULL DEFAULT 0;

-- Follow-ups reply in the thread started by the first email.
ALTER TABLE campaign_enrollments ADD COLUMN thread_subject TEXT;
