-- Extend D1 schema with full 9-field public corpus license ledger and signed rule pack registry.
-- Strictly zero customer clinical document text, zero quotes, zero file paths.

CREATE TABLE IF NOT EXISTS signed_rule_packs (
  version TEXT PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('stable', 'canary')),
  sha256 TEXT NOT NULL,
  signature_base64 TEXT NOT NULL,
  signed_at_sec INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS license_ledger_entries_v2 (
  source_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  rights_holder TEXT NOT NULL,
  version TEXT NOT NULL,
  can_download TEXT NOT NULL CHECK (can_download IN ('PERMITTED', 'PROHIBITED', 'REQUIRES_WRITTEN_LICENSE', 'PENDING_COUNSEL_REVIEW')),
  can_process TEXT NOT NULL CHECK (can_process IN ('PERMITTED', 'PROHIBITED', 'REQUIRES_WRITTEN_LICENSE', 'PENDING_COUNSEL_REVIEW')),
  can_upload_third_party TEXT NOT NULL CHECK (can_upload_third_party IN ('PERMITTED', 'PROHIBITED', 'REQUIRES_WRITTEN_LICENSE', 'PENDING_COUNSEL_REVIEW')),
  can_train TEXT NOT NULL CHECK (can_train IN ('PERMITTED', 'PROHIBITED', 'REQUIRES_WRITTEN_LICENSE', 'PENDING_COUNSEL_REVIEW')),
  can_redistribute TEXT NOT NULL CHECK (can_redistribute IN ('PERMITTED', 'PROHIBITED', 'REQUIRES_WRITTEN_LICENSE', 'PENDING_COUNSEL_REVIEW')),
  signing_requirements_and_evidence TEXT NOT NULL,
  updated_at_sec INTEGER NOT NULL
);
