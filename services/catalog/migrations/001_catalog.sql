CREATE TABLE movies (
  id uuid PRIMARY KEY,
  title text NOT NULL,
  synopsis text NOT NULL,
  duration_minutes int NOT NULL CHECK (duration_minutes > 0),
  rating text NOT NULL
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  movie_id uuid NOT NULL REFERENCES movies (id),
  room text NOT NULL,
  starts_at timestamptz NOT NULL,
  price_cents int NOT NULL CHECK (price_cents >= 0)
);

CREATE TABLE seats (
  session_id uuid NOT NULL REFERENCES sessions (id),
  seat_id text NOT NULL,
  row_label text NOT NULL,
  seat_number int NOT NULL,
  PRIMARY KEY (session_id, seat_id)
);
