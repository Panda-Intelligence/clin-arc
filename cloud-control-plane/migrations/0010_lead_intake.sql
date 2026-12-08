-- Business contact requests only. Never store clinical documents or challenge tokens.
CREATE TABLE inbound_leads (
  reference TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  request_sha256 TEXT NOT NULL,
  challenge_sha256 TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL CHECK(length(email) BETWEEN 3 AND 254),
  organization TEXT NOT NULL CHECK(length(organization) BETWEEN 1 AND 120),
  contact_name TEXT CHECK(contact_name IS NULL OR length(contact_name) BETWEEN 1 AND 80),
  topic TEXT NOT NULL CHECK(topic IN ('pilot','team','enterprise','security')),
  seats TEXT CHECK(seats IS NULL OR seats IN ('1-5','6-25','25+')),
  origin TEXT NOT NULL,
  consent_version TEXT NOT NULL CHECK(consent_version = 'contact-v1'),
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','contacted','closed')),
  ip_hour_key TEXT NOT NULL,
  email_day_key TEXT NOT NULL,
  created_at_sec INTEGER NOT NULL,
  updated_at_sec INTEGER NOT NULL,
  expires_at_sec INTEGER NOT NULL
);
CREATE INDEX inbound_leads_status_created ON inbound_leads(status,created_at_sec,reference);
CREATE INDEX inbound_leads_created ON inbound_leads(created_at_sec,reference);
CREATE INDEX inbound_leads_ip_hour ON inbound_leads(ip_hour_key);
CREATE INDEX inbound_leads_email_day ON inbound_leads(email_day_key);
CREATE INDEX inbound_leads_expiry ON inbound_leads(expires_at_sec);
