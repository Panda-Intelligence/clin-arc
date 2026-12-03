-- Preserve the exact issuing code for new activations. Older seats remain NULL because
-- their issuing code cannot be reconstructed safely; releasing them never changes another code.
ALTER TABLE activated_device_seats ADD COLUMN code_hash_sha256 TEXT
  REFERENCES seat_activation_codes(code_hash_sha256);
CREATE INDEX idx_activated_seats_code ON activated_device_seats(code_hash_sha256);

-- The statement and these triggers run atomically in SQLite/D1, including concurrent redemption.
CREATE TRIGGER activated_seat_validate_code BEFORE INSERT ON activated_device_seats
WHEN NEW.code_hash_sha256 IS NOT NULL
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM seat_activation_codes c JOIN subscriptions s ON s.subscription_id = c.subscription_id
    WHERE c.code_hash_sha256 = NEW.code_hash_sha256
      AND c.subscription_id = NEW.subscription_id AND c.revoked = 0
      AND c.expires_at_sec >= NEW.activated_at_sec AND s.status IN ('active', 'trialing')
  ) THEN RAISE(ABORT, 'ACTIVATION_CODE_NOT_AVAILABLE') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM seat_activation_codes
    WHERE code_hash_sha256 = NEW.code_hash_sha256 AND redeemed_seats >= max_seats
  ) THEN RAISE(ABORT, 'SEAT_LIMIT_EXCEEDED') END;
END;

CREATE TRIGGER activated_seat_claim_capacity AFTER INSERT ON activated_device_seats
WHEN NEW.code_hash_sha256 IS NOT NULL
BEGIN
  UPDATE seat_activation_codes SET redeemed_seats = redeemed_seats + 1
  WHERE code_hash_sha256 = NEW.code_hash_sha256;
END;

CREATE TRIGGER activated_seat_release_capacity AFTER DELETE ON activated_device_seats
WHEN OLD.code_hash_sha256 IS NOT NULL
BEGIN
  UPDATE seat_activation_codes
  SET redeemed_seats = CASE WHEN redeemed_seats > 0 THEN redeemed_seats - 1 ELSE 0 END
  WHERE code_hash_sha256 = OLD.code_hash_sha256;
END;

-- New manifests reference immutable content-addressed objects. NULL retains the legacy object path.
ALTER TABLE signed_rule_packs ADD COLUMN r2_object_key TEXT;
