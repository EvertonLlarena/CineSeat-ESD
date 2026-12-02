#!/usr/bin/env bash
# Experiment E1: the three seat-lock strategies (conditional update, SELECT FOR UPDATE and
# a Redis lock) under the same load, with 3 replicas of Reservations:
#   race        1,000 simultaneous attempts on one seat (criterion 1);
#   contention  100 VUs asking for seat pairs in a hot area of 20 seats for 60 s, with
#               2 s holds so the seats keep coming back.
# Correctness is checked in the database after each run. During the run a test-only trigger
# records the real time (clock_timestamp) of every change of a seat's owner, so the check is
# exact: a seat may pass from one reservation to another only after the first one's deadline.
# (A transaction's own start time is not enough: with locks it may start before the deadline
# and take the seat legitimately after waiting.) The trigger costs the same for every strategy.
source "$(dirname "$0")/../lib/common.sh"

STRATEGIES=${STRATEGIES:-conditional for_update redis}
DURATION=${DURATION:-60s}
VUS=${VUS:-100}
export REPLICAS=${REPLICAS:-3}

start_audit() {
  sql reservations "
    CREATE TABLE IF NOT EXISTS e1_seat_audit (id bigserial PRIMARY KEY, session_id uuid, seat_id text,
      reservation_id uuid, status text, at timestamptz);
    TRUNCATE e1_seat_audit;
    CREATE OR REPLACE FUNCTION e1_audit() RETURNS trigger LANGUAGE plpgsql AS \$\$
    BEGIN
      INSERT INTO e1_seat_audit (session_id, seat_id, reservation_id, status, at)
      VALUES (NEW.session_id, NEW.seat_id, NEW.reservation_id, NEW.status, clock_timestamp());
      RETURN NEW;
    END \$\$;
    DROP TRIGGER IF EXISTS e1_audit ON session_seats;
    CREATE TRIGGER e1_audit AFTER UPDATE ON session_seats FOR EACH ROW
      WHEN (NEW.reservation_id IS DISTINCT FROM OLD.reservation_id OR NEW.status IS DISTINCT FROM OLD.status)
      EXECUTE FUNCTION e1_audit();" >/dev/null
}

stop_audit() {
  sql reservations 'DROP TRIGGER IF EXISTS e1_audit ON session_seats; DROP FUNCTION IF EXISTS e1_audit(); DROP TABLE IF EXISTS e1_seat_audit;' >/dev/null
}
trap stop_audit EXIT

# Seats that passed to a new reservation while the previous one's hold was still running: must be 0.
overlaps() {
  sql reservations "
    WITH ev AS (
      SELECT reservation_id, status, at,
             lag(status) OVER w AS previous_status, lag(reservation_id) OVER w AS previous_reservation
      FROM e1_seat_audit WINDOW w AS (PARTITION BY session_id, seat_id ORDER BY at, id))
    SELECT count(*) FROM ev JOIN reservations previous ON previous.id = ev.previous_reservation
    WHERE ev.status = 'HELD' AND ev.previous_status = 'HELD' AND previous.expires_at >= ev.at"
}

log 'context'
context
results=()

for strategy in $STRATEGIES; do
  log "strategy $strategy: race (1,000 attempts on one seat)"
  SEAT_LOCK_STRATEGY=$strategy HOLD_SECONDS=300 stack_up
  [ "$(admin GET /reservations/status | json "d['seatLockStrategy']")" = "$strategy" ] || fail "Reservations is not running $strategy"
  reset_data
  race=ok
  k6 criterion1-same-seat.js >/dev/null || race=FAILED
  file="$RESULTS_DIR/criterion1-same-seat.json"
  race_line="$(k6_metric "$file" attempt_201) won, $(k6_metric "$file" attempt_409) refused, $(k6_metric "$file" attempt_other) other;"
  race_line+=" p95 $(k6_metric "$file" 'http_req_duration{name:POST /api/reservations}' 'p(95)') ms;"
  race_line+=" holders in the database: $(sql reservations "SELECT count(*) FROM reservations WHERE 'E6' = ANY(seat_ids)") ($race)"
  echo "$race_line"

  log "strategy $strategy: contention ($VUS VUs, $DURATION, 2 s holds)"
  SEAT_LOCK_STRATEGY=$strategy HOLD_SECONDS=2 stack_up
  reset_data
  start_audit
  contention=ok
  k6 e1-contention.js -e VUS="$VUS" -e DURATION="$DURATION" -e LABEL="e1-contention-$strategy" >/dev/null || contention=FAILED
  file="$RESULTS_DIR/e1-contention-$strategy.json"
  held=$(k6_metric "$file" attempt_201)
  refused=$(k6_metric "$file" attempt_409)
  rate=$(k6_metric "$file" http_reqs rate)
  p95=$(k6_metric "$file" 'http_req_duration{name:POST /api/reservations}' 'p(95)')
  p99=$(k6_metric "$file" 'http_req_duration{name:POST /api/reservations}' 'p(99)')
  bad=$(overlaps)
  changes=$(sql reservations "SELECT count(*) FROM e1_seat_audit WHERE status = 'HELD'")
  stop_audit
  [ "$bad" = 0 ] || contention=FAILED
  line=$(printf '%s held, %s refused, %s other; %.0f req/s; p95 %.1f ms, p99 %.1f ms; seats taken %s times, %s while still held (%s)' \
    "$held" "$refused" "$(k6_metric "$file" attempt_other)" "$rate" "$p95" "$p99" "$changes" "$bad" "$contention")
  echo "$line"
  results+=("$strategy | race: $race_line | contention: $line")
done

log 'summary'
printf '%s\n' "${results[@]}"

# Leave the stack with the default strategy and hold time.
SEAT_LOCK_STRATEGY=conditional HOLD_SECONDS=300 stack_up
printf '%s\n' "${results[@]}" | grep -q FAILED && fail 'at least one strategy failed a check'
ok 'every strategy kept every seat to a single reservation'
