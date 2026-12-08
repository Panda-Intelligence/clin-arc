-- Operator-issued evaluation accounts are independent of Stripe billing.
-- Labels and email are business contact data, never clinical document content.
CREATE TABLE pilot_accounts (
  org_id TEXT PRIMARY KEY REFERENCES sponsor_organizations(org_id),
  request_id TEXT NOT NULL UNIQUE,
  subscription_id TEXT NOT NULL UNIQUE REFERENCES subscriptions(subscription_id),
  organization_label TEXT NOT NULL CHECK (length(organization_label) BETWEEN 1 AND 160),
  contact_email TEXT NOT NULL CHECK (length(contact_email) BETWEEN 3 AND 254),
  billing_source TEXT NOT NULL CHECK (billing_source = 'manual_pilot'),
  max_seats INTEGER NOT NULL CHECK (max_seats BETWEEN 1 AND 25),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at = starts_at + 2592000)
);
CREATE INDEX pilot_accounts_expiry ON pilot_accounts(ends_at);

-- A replacement activation code cannot multiply the account's purchased/evaluation capacity.
CREATE TRIGGER pilot_account_seat_limit BEFORE INSERT ON activated_device_seats
WHEN EXISTS (SELECT 1 FROM pilot_accounts WHERE subscription_id=NEW.subscription_id)
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM pilot_accounts WHERE subscription_id=NEW.subscription_id
      AND NEW.activated_at_sec < ends_at
  ) THEN RAISE(ABORT, 'ACTIVATION_CODE_NOT_AVAILABLE') END;
  SELECT CASE WHEN (
    SELECT COUNT(*) FROM activated_device_seats WHERE subscription_id=NEW.subscription_id
  ) >= (
    SELECT max_seats FROM pilot_accounts WHERE subscription_id=NEW.subscription_id
  ) THEN RAISE(ABORT, 'SEAT_LIMIT_EXCEEDED') END;
END;

-- The 30-day grant is immutable. Conversion creates a separate paid entitlement.
CREATE TRIGGER pilot_account_immutable BEFORE UPDATE ON pilot_accounts
BEGIN SELECT RAISE(ABORT, 'PILOT_GRANT_IMMUTABLE'); END;
CREATE TRIGGER pilot_subscription_boundary BEFORE UPDATE ON subscriptions
WHEN EXISTS (SELECT 1 FROM pilot_accounts WHERE subscription_id=OLD.subscription_id)
 AND (NEW.subscription_id<>OLD.subscription_id OR NEW.customer_id<>OLD.customer_id
      OR NEW.current_period_end_sec<>OLD.current_period_end_sec
      OR NEW.status NOT IN ('trialing','canceled'))
BEGIN SELECT RAISE(ABORT, 'PILOT_GRANT_IMMUTABLE'); END;
