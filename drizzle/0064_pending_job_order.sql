-- Match the scheduler's normalized timestamp expression for legacy and ISO dates.
CREATE INDEX IF NOT EXISTS idx_jobs_pending_order
ON jobs(name, strftime('%Y-%m-%dT%H:%M:%fZ', run_at))
WHERE status = 'pending';
