-- Opaque browser sessions and one-time OIDC transactions. No IdP tokens persist.
CREATE TABLE admin_oauth_transactions (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft')),
  nonce TEXT NOT NULL,
  pkce_verifier TEXT NOT NULL,
  expires_at_sec INTEGER NOT NULL
);
CREATE INDEX admin_oauth_transactions_expiry ON admin_oauth_transactions(expires_at_sec);

CREATE TABLE admin_sessions (
  session_hash TEXT PRIMARY KEY,
  identity_json TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  expires_at_sec INTEGER NOT NULL,
  created_at_sec INTEGER NOT NULL
);
CREATE INDEX admin_sessions_expiry ON admin_sessions(expires_at_sec);
