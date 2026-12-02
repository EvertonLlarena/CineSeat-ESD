-- The state of every seat lives here: this service is its only owner (ADR-001).
CREATE TABLE session_seats (
  session_id uuid NOT NULL,
  seat_id text NOT NULL,
  status text NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'HELD', 'SOLD')),
  reservation_id uuid,
  -- NULL while a payment is in progress, so nobody can take the seat meanwhile.
  hold_expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, seat_id)
);

CREATE INDEX session_seats_reservation ON session_seats (reservation_id);

CREATE TABLE reservations (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  user_email text NOT NULL,
  user_name text NOT NULL,
  session_id uuid NOT NULL,
  seat_ids text[] NOT NULL,
  amount_cents int NOT NULL CHECK (amount_cents >= 0),
  status text NOT NULL CHECK (status IN ('HELD', 'PAYMENT_PENDING', 'CONFIRMED', 'RELEASED')),
  release_reason text,
  expires_at timestamptz NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  UNIQUE (user_id, idempotency_key)
);

CREATE INDEX reservations_due ON reservations (expires_at) WHERE status IN ('HELD', 'PAYMENT_PENDING');
CREATE INDEX reservations_user ON reservations (user_id, created_at DESC);

-- Events wait here, written in the same transaction as the change they describe (ADR-004).
CREATE TABLE outbox (
  id uuid PRIMARY KEY,
  routing_key text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE INDEX outbox_pending ON outbox (created_at) WHERE published_at IS NULL;
