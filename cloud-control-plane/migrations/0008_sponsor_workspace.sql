CREATE TABLE IF NOT EXISTS sponsor_organizations (
  org_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sponsor_members (
  member_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES sponsor_organizations(org_id),
  org_role TEXT NOT NULL CHECK (org_role IN ('owner','member')),
  UNIQUE(org_id, member_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS sponsor_one_owner ON sponsor_members(org_id) WHERE org_role='owner';
CREATE TABLE IF NOT EXISTS sponsor_studies (
  study_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES sponsor_organizations(org_id),
  registry_id TEXT NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('NA','EARLY_PHASE1','PHASE1','PHASE2','PHASE3','PHASE4')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  changed_by TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  UNIQUE(org_id, study_id),
  UNIQUE(org_id, registry_id)
);
CREATE TABLE IF NOT EXISTS sponsor_grants (
  org_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  study_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
  PRIMARY KEY (member_id, study_id),
  FOREIGN KEY (org_id, member_id) REFERENCES sponsor_members(org_id, member_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, study_id) REFERENCES sponsor_studies(org_id, study_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS sponsor_invites (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL UNIQUE REFERENCES sponsor_members(member_id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sponsor_sessions (
  token_hash TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES sponsor_members(member_id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sponsor_session_expiry ON sponsor_sessions(expires_at);
CREATE INDEX IF NOT EXISTS sponsor_session_member ON sponsor_sessions(member_id);
CREATE VIEW IF NOT EXISTS sponsor_study_access AS
  SELECT m.org_id, m.member_id, s.study_id, s.registry_id, s.phase, s.revision,
         CASE WHEN m.org_role='owner' THEN 'owner' ELSE g.role END AS access_role
  FROM sponsor_members m
  JOIN sponsor_studies s ON m.org_id=s.org_id
  LEFT JOIN sponsor_grants g ON g.org_id=m.org_id AND g.member_id=m.member_id AND g.study_id=s.study_id
  WHERE m.org_role='owner' OR g.member_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS sponsor_study_versions (
  org_id TEXT NOT NULL,
  study_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  registry_id TEXT NOT NULL,
  phase TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, study_id, revision),
  FOREIGN KEY (org_id,study_id) REFERENCES sponsor_studies(org_id,study_id)
);
CREATE TRIGGER IF NOT EXISTS sponsor_study_created AFTER INSERT ON sponsor_studies
BEGIN
  INSERT INTO sponsor_study_versions VALUES
    (NEW.org_id, NEW.study_id, NEW.revision, NEW.registry_id, NEW.phase, NEW.changed_by, NEW.changed_at);
END;
CREATE TRIGGER IF NOT EXISTS sponsor_study_edited AFTER UPDATE ON sponsor_studies
BEGIN
  INSERT INTO sponsor_study_versions VALUES
    (NEW.org_id, NEW.study_id, NEW.revision, NEW.registry_id, NEW.phase, NEW.changed_by, NEW.changed_at);
END;
