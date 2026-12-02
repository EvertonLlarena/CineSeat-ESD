#!/usr/bin/env bash
# Criterion 5 (Circuit Breaker): Payment stopped, then slow. Expected: the circuit opens,
# payments answer 503 in under 1 s while it is open, the seat map keeps its p95, and the
# circuit closes again by itself through half-open once Payment is back.
#
# The breaker opens only with at least BREAKER_VOLUME_THRESHOLD (10) calls in its rolling
# window (10 s), so failures are driven by bursts of concurrent payments. A short
# sequential phase first shows what a single user sees when traffic is too low to open it.
# One Reservations replica, because each replica keeps its own breaker.
source "$(dirname "$0")/../lib/common.sh"

SESSIONS=(c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601 c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f602 c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603)
MAP_SESSION=${SESSIONS[0]}
BURST=${BURST:-10}
SEQUENTIAL=${SEQUENTIAL:-6}
OPEN_SAMPLES=${OPEN_SAMPLES:-20}
MAP_SAMPLES=${MAP_SAMPLES:-200}
export REPLICAS=1
export HOLD_SECONDS=${HOLD_SECONDS:-30}

# The next seat to hold lives in a file: some helpers run in subshells.
SEAT_COUNTER=$(mktemp)
trap 'rm -f "$SEAT_COUNTER"' EXIT
echo 0 >"$SEAT_COUNTER"

# Holds the next free seat (session by session) and prints the reservation id.
new_hold() {
  local index session row seat
  index=$(cat "$SEAT_COUNTER")
  echo $((index + 1)) >"$SEAT_COUNTER"
  session=${SESSIONS[$((index / 120))]}
  row=$(echo ABCDEFGHIJ | cut -c$((index % 120 / 12 + 1)))
  seat="$row$((index % 12 + 1))"
  curl -fsS -X POST "$GATEWAY/api/reservations" -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
    -H "idempotency-key: c5-$RUN-$index" -d "{\"sessionId\":\"$session\",\"seatIds\":[\"$seat\"]}" | json "d['id']"
}

# Pays a reservation and prints "<status> <seconds>".
pay() {
  curl -sS -o /dev/null -w '%{http_code} %{time_total}\n' -X POST "$GATEWAY/api/reservations/$1/pay" \
    -H "authorization: Bearer $TOKEN"
}
pay_new() { pay "$(new_hold)"; }

# Holds N seats, then pays all of them at the same time.
pay_burst() {
  local ids=() id
  for _ in $(seq 1 "$1"); do ids+=("$(new_hold)"); done
  for id in "${ids[@]}"; do pay "$id" & done
  wait
}

circuit() { admin GET /reservations/status | json "d['circuit']"; }

# p95 in ms of a list of seconds on stdin.
p95() { sort -n | awk '{v[NR] = $1} END {i = int(NR * 0.95 + 0.999); printf "%.1f", v[i] * 1000}'; }

map_p95() {
  for _ in $(seq 1 "$MAP_SAMPLES"); do
    curl -fsS -o /dev/null -w '%{time_total}\n' "$GATEWAY/api/catalog/sessions/$MAP_SESSION/seat-map"
  done | p95
}

# A single user paying one purchase after another: too few calls to open the circuit.
sequential() {
  local line
  for i in $(seq 1 "$SEQUENTIAL"); do
    line=$(pay_new)
    echo "  sequential payment $i: $line"
  done
  echo "after $SEQUENTIAL sequential failures the circuit is $(circuit)"
}

# Bursts of concurrent payments until the circuit refuses, then OPEN_SAMPLES refusals.
until_open() {
  local bursts=0 failed=0 out
  while :; do
    out=$(pay_burst "$BURST")
    bursts=$((bursts + 1))
    failed=$((failed + $(echo "$out" | awk '$1 != 503' | wc -l)))
    echo "  burst $bursts: $(echo "$out" | awk '{print $1}' | sort | uniq -c | xargs), slowest $(echo "$out" | awk '{print $2}' | sort -n | tail -1) s"
    echo "$out" | grep -q '^503' && break
    [ "$bursts" -lt 5 ] || fail "the circuit did not open after $bursts bursts"
  done
  echo "circuit $(circuit) after $failed failed charges in $bursts burst(s) of $BURST"
  local times not503
  times=$(for _ in $(seq 1 "$OPEN_SAMPLES"); do pay_new; done)
  not503=$(echo "$times" | awk '$1 != 503' | wc -l)
  echo "while open: $OPEN_SAMPLES payments, non-503 answers: $not503," \
    "503 latency p95 $(echo "$times" | awk '{print $2}' | p95) ms, max $(echo "$times" | awk '{print $2}' | sort -n | tail -1) s"
  [ "$not503" = 0 ] || fail 'payments were not refused while the circuit was open'
  echo "$times" | awk '$2 >= 1 {exit 1}' || fail 'a refusal took 1 s or more'
}

# Waits for half-open, then pays once: the trial call must close the circuit.
recover() {
  local since=$1 line
  wait_for 60 halfOpen circuit || fail 'the circuit never went half-open'
  echo "half-open $(($(date +%s) - since)) s after the provider came back"
  line=$(pay_new)
  echo "trial payment: $line; circuit now $(circuit)"
  [ "${line%% *}" = 200 ] || fail 'the trial payment did not succeed'
  [ "$(circuit)" = closed ] || fail 'the circuit did not close'
}

log 'context'
context
HOLD_SECONDS=$HOLD_SECONDS stack_up
reset_data
ADMIN_TOKEN=$(admin_token)
export ADMIN_TOKEN
TOKEN=$(new_user_token)
RUN=$(date +%s)
payment_faults 0 0 0

log 'baseline'
echo "circuit: $(circuit); seat map p95: $(map_p95) ms; payment: $(pay_new)"

log 'A. Payment stopped (docker compose stop payment)'
docker compose stop payment >/dev/null
sequential
until_open
echo "seat map p95 with the circuit open: $(map_p95) ms"
docker compose start payment >/dev/null
docker compose up --detach --wait payment >/dev/null
recover "$(date +%s)"

log 'B. Payment slow (latency 3000 ms, client timeout 2000 ms)'
payment_faults 0 0 3000
until_open
echo "seat map p95 with the circuit open: $(map_p95) ms"
payment_faults 0 0 0
recover "$(date +%s)"

log 'every purchase cut off by the failures is settled'
"$ROOT/tests/resilience/saga-invariant.sh" --settle 180

HOLD_SECONDS=300 stack_up
