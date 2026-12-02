-- One row per event already handled, so a redelivered event never sends a second e-mail.
CREATE TABLE processed_events (
  event_id uuid PRIMARY KEY,
  event_type text NOT NULL,
  reservation_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
