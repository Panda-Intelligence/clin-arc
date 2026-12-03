-- D1 Migration 0003: Workstation Seat Activation Codes, Activated Device Seats, Leases & R2 Manifest Metadata
-- Strictly zero customer clinical document text, zero quotes, zero hostnames/usernames/paths.

CREATE TABLE IF NOT EXISTS seat_activation_codes (
  code_hash_sha256 TEXT PRIMARY KEY,
  code_prefix TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  max_seats INTEGER NOT NULL CHECK (max_seats >= 1 AND max_seats <= 500),
  redeemed_seats INTEGER NOT NULL DEFAULT 0 CHECK (redeemed_seats >= 0),
  expires_at_sec INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  created_at_sec INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS activated_device_seats (
  seat_id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  device_fingerprint_sha256 TEXT NOT NULL,
  app_version TEXT NOT NULL,
  activated_at_sec INTEGER NOT NULL,
  last_lease_refresh_sec INTEGER NOT NULL,
  UNIQUE(subscription_id, device_fingerprint_sha256)
);

CREATE TABLE IF NOT EXISTS issued_license_leases (
  subscription_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  valid_until_sec INTEGER NOT NULL,
  offline_grace_until_sec INTEGER NOT NULL,
  signature_base64 TEXT NOT NULL,
  issued_at_sec INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rejected_ingress_counters (
  reason_code TEXT PRIMARY KEY,
  rejected_count INTEGER NOT NULL CHECK (rejected_count >= 0)
);

CREATE TABLE IF NOT EXISTS finetune_corpus_queue (
  queue_key TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  enqueued_at_sec INTEGER NOT NULL
);
