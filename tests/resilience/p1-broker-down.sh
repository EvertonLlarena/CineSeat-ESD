#!/usr/bin/env bash
# P1 (Outbox): RabbitMQ is stopped in the middle of a purchase load and started again.
# Expected: purchases keep working while it is down, events wait in the outbox, and after
# it returns every event is published and every confirmation e-mail is sent: 0 lost.
source "$(dirname "$0")/../lib/common.sh"

PURCHASES=${PURCHASES:-240}
RATE=${RATE:-2}
DOWN_AT=${DOWN_AT:-20}
DOWN_FOR=${DOWN_FOR:-50}
export REPLICAS=${REPLICAS:-2}

pending() { sql reservations 'SELECT count(*) FROM outbox WHERE published_at IS NULL'; }
confirmed() { sql reservations "SELECT count(*) FROM reservations WHERE status = 'CONFIRMED'"; }
emailed() { sql notifications "SELECT count(*) FROM processed_events WHERE event_type = 'reservation.confirmed'"; }

log 'context'
context
stack_up
reset_data

log "k6: $PURCHASES purchases at $RATE/s; RabbitMQ down from t+${DOWN_AT}s for ${DOWN_FOR}s"
k6 purchases.js -e ITERATIONS="$PURCHASES" -e RATE="$RATE" -e LABEL=p1-purchases >"$RESULTS_DIR/p1-k6.log" 2>&1 &
k6_pid=$!
sleep "$DOWN_AT"
docker compose stop rabbitmq >/dev/null
down=$(date -u +%FT%T)
echo "[$(date +%T)] rabbitmq stopped; confirmed so far: $(confirmed), outbox pending: $(pending)"
for _ in $(seq 1 $((DOWN_FOR / 10))); do
  sleep 10
  echo "[$(date +%T)] broker down: confirmed $(confirmed), outbox pending $(pending)"
done
docker compose start rabbitmq >/dev/null
up=$(date -u +%FT%T)
echo "[$(date +%T)] rabbitmq started again; outbox pending: $(pending)"
wait "$k6_pid" || true
cat "$RESULTS_DIR/p1-k6.log"

log 'after the broker came back'
during=$(sql reservations "SELECT count(*) FROM reservations WHERE status = 'CONFIRMED' AND updated_at BETWEEN '$down' AND '$up'")
echo "purchases confirmed while the broker was down: $during"
[ "$during" -gt 0 ] || fail 'no purchase was confirmed while the broker was down'
wait_for 120 0 pending || fail 'the outbox did not drain'
echo "outbox drained: $(sql reservations 'SELECT count(*) FROM outbox') events, all published"
total=$(confirmed)
wait_for 180 "$total" emailed || fail "only $(emailed) of $total confirmations were e-mailed"
echo "confirmation e-mails: $(emailed) of $total confirmed purchases"
ok 'no event lost: every confirmation published and e-mailed once'
