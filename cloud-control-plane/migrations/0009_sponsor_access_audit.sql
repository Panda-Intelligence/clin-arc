CREATE TABLE sponsor_access_audit (
  org_id TEXT NOT NULL REFERENCES sponsor_organizations(org_id),
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  event_type TEXT NOT NULL CHECK (event_type IN ('INVITE_ISSUED','INVITE_REISSUED','INVITE_REDEEMED','STUDY_ACCESS_CHANGED','MEMBER_REVOKED')),
  actor_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  study_id TEXT,
  previous_role TEXT CHECK (previous_role IN ('owner','member','editor','viewer')),
  new_role TEXT CHECK (new_role IN ('owner','member','editor','viewer')),
  occurred_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, sequence)
);
-- Retain the original actor and target IDs after a membership is ended.
CREATE TRIGGER sponsor_audit_no_update BEFORE UPDATE ON sponsor_access_audit
BEGIN SELECT RAISE(ABORT, 'Sponsor access history is append-only'); END;
CREATE TRIGGER sponsor_audit_no_delete BEFORE DELETE ON sponsor_access_audit
BEGIN SELECT RAISE(ABORT, 'Sponsor access history is append-only'); END;
