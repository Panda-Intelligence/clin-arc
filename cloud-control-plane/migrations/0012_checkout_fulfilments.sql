-- Self-serve purchases: one row per completed Stripe Checkout Session.
-- No customer email, name or address is stored; Stripe holds billing identity.
-- The activation code is kept only AES-GCM sealed for the post-payment page (24 h).
CREATE TABLE IF NOT EXISTS checkout_fulfilments (
  checkout_session_id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(subscription_id),
  plan_id TEXT NOT NULL CHECK (plan_id IN ('individual', 'team', 'study')),
  seats INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 500),
  code_hash_sha256 TEXT NOT NULL UNIQUE,
  code_ciphertext TEXT NOT NULL,
  reveal_until_sec INTEGER NOT NULL,
  email_status TEXT NOT NULL CHECK (email_status IN ('sent', 'not_configured', 'failed', 'no_address')),
  created_at_sec INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS checkout_fulfilments_subscription ON checkout_fulfilments(subscription_id);
