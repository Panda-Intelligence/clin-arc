-- Migration 0004: Admin operational audit log for Kumo Control-Plane mutations
-- Stores bounded operational codes/summaries only (zero clinical text, quotes, or workstation paths).

CREATE TABLE IF NOT EXISTS admin_audit_events (
  audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  recorded_at_sec INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_events_recorded_at
  ON admin_audit_events (recorded_at_sec DESC, audit_id DESC);
