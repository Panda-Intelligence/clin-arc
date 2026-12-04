-- Preserve event ordering across retries and Worker restarts.
ALTER TABLE subscriptions ADD COLUMN stripe_event_created_sec INTEGER NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN stripe_event_id TEXT NOT NULL DEFAULT '';
