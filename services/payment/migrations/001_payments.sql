-- One row per reservation: the reservation id is the idempotency key of the charge.
-- A void before any charge leaves a VOIDED tombstone that makes a late charge fail.
CREATE TABLE payments (
  reservation_id uuid PRIMARY KEY,
  amount_cents int NOT NULL DEFAULT 0 CHECK (amount_cents >= 0),
  status text NOT NULL CHECK (status IN ('APPROVED', 'DECLINED', 'VOIDED', 'REFUNDED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
