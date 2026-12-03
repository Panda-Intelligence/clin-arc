-- ClinArc Minimal Cloud Control Plane D1 Schema (UK/EEA Jurisdiction)
-- Strictly separated from customer local clinical documents (zero document text/quotes/paths).

CREATE TABLE IF NOT EXISTS billing_events (
  stripe_event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  processed_at_iso TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  subscription_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  current_period_end_sec INTEGER NOT NULL,
  updated_at_iso TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS minimal_telemetry_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  event_type TEXT NOT NULL,
  rule_id TEXT,
  status TEXT NOT NULL,
  version_id TEXT NOT NULL,
  received_at_iso TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public_corpus_ledger (
  source_id TEXT PRIMARY KEY,
  can_train TEXT NOT NULL CHECK (can_train IN ('PERMITTED', 'PROHIBITED', 'REQUIRES_WRITTEN_LICENSE', 'PENDING_COUNSEL_REVIEW')),
  evidence_note TEXT NOT NULL
);
