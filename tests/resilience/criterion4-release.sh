#!/usr/bin/env bash
# Criterion 4 (release within 5 s): abandoned holds, never paid, must return their seats
# at most 5 s after the deadline. Measured in the database (released_at - expires_at) and
# by the seat_release_delay_seconds histogram that every replica exports (read from each
# replica, before and after, so the counts are exact).
source "$(dirname "$0")/../lib/common.sh"

HOLDS=${HOLDS:-300}
RATE=${RATE:-30}
export REPLICAS=${REPLICAS:-3}
export HOLD_SECONDS=${HOLD_SECONDS:-10}

# Sums seat_release_delay_seconds over every replica: "<releases within 5 s> <releases>".
histogram() {
  for i in $(seq 1 "$REPLICAS"); do
    docker compose exec -T --index "$i" reservations wget -qO- http://127.0.0.1:3002/metrics
  done | awk '/^seat_release_delay_seconds_bucket\{.*le="5"[,}]/ {w += $NF} /^seat_release_delay_seconds_count/ {n += $NF} END {printf "%d %d\n", w, n}'
}

log 'context'
context
HOLD_SECONDS=$HOLD_SECONDS stack_up
reset_data
read -r within0 total0 <<<"$(histogram)"

log "k6: $HOLDS holds of ${HOLD_SECONDS}s, abandoned without payment"
k6 purchases.js -e ITERATIONS="$HOLDS" -e RATE="$RATE" -e PAY=false -e LABEL=criterion4-holds || fail 'k6 failed'
held=$(k6_metric "$RESULTS_DIR/criterion4-holds.json" hold_201)
[ "$held" = "$HOLDS" ] || fail "expected $HOLDS holds, got $held"

echo "waiting for the deadlines (${HOLD_SECONDS}s) and the sweeper"
wait_for 60 0 sql reservations "SELECT count(*) FROM reservations WHERE status = 'HELD'" || fail 'holds were not released'

log 'release delay (database)'
sql reservations "SELECT count(*) || ' released; delay p50 ' || round(percentile_cont(0.5) WITHIN GROUP (ORDER BY d)::numeric, 3)
    || ' s, p95 ' || round(percentile_cont(0.95) WITHIN GROUP (ORDER BY d)::numeric, 3)
    || ' s, max ' || round(max(d)::numeric, 3) || ' s; over 5 s: ' || count(*) FILTER (WHERE d > 5)
  FROM (SELECT extract(epoch FROM released_at - expires_at) AS d FROM reservations WHERE release_reason = 'expired') t"
late=$(sql reservations "SELECT count(*) FROM reservations WHERE release_reason = 'expired' AND released_at - expires_at > interval '5 seconds'")
free=$(sql reservations "SELECT count(*) FROM session_seats WHERE status = 'AVAILABLE'")
echo "seats available again: $free of $(sql reservations 'SELECT count(*) FROM session_seats')"

log 'release delay (seat_release_delay_seconds, all replicas)'
read -r within1 total1 <<<"$(histogram)"
echo "histogram: $((within1 - within0)) of $((total1 - total0)) releases within 5 s"

[ "$late" = 0 ] || fail "$late holds took more than 5 s to be released"
ok "every abandoned hold released within 5 s"

# Leave the stack with the default hold time.
HOLD_SECONDS=300 stack_up
