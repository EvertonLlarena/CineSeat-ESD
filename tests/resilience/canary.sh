#!/usr/bin/env bash
# Canary release of Reservations: a second release (Compose profile "canary") behind the
# same gateway receives CANARY_WEIGHT percent of the traffic. While purchases run, this
# script compares the 5xx rate of both releases every INTERVAL seconds and sets the weight
# back to 0 when the canary is worse than the stable release by more than THRESHOLD points.
#   A. healthy canary: the weight stays;
#   B. canary with FAULT_ERROR_RATE=0.3 (a bad release): the weight goes back to 0.
source "$(dirname "$0")/../lib/common.sh"

WEIGHT=${WEIGHT:-20}
INTERVAL=${INTERVAL:-5}
THRESHOLD=${THRESHOLD:-5}      # percentage points
MIN_REQUESTS=${MIN_REQUESTS:-10}
PURCHASES=${PURCHASES:-150}
RATE=${RATE:-5}
BAD_FAULT_RATE=${BAD_FAULT_RATE:-0.3}
export REPLICAS=${REPLICAS:-2}
export HOLD_SECONDS=${HOLD_SECONDS:-30}

# "stable_total stable_5xx canary_total canary_5xx" from the gateway's counters.
counts() {
  curl -fsS "$GATEWAY/metrics" | awk '
    /^gateway_reservations_responses_total\{/ {
      match($0, /release="[a-z]+"/); r = substr($0, RSTART + 9, RLENGTH - 10)
      total[r] += $NF; if ($0 ~ /code_class="5xx"/) errors[r] += $NF
    }
    END { printf "%d %d %d %d\n", total["stable"], errors["stable"], total["canary"], errors["canary"] }'
}

weight() { admin GET /canary | json "d['weight']"; }

# Starts (or recreates) the canary release with a given fault rate; the gateway routes to it.
start_canary() {
  RESERVATIONS_CANARY_URL=http://reservations-canary:3002 CANARY_WEIGHT=0 CANARY_FAULT_RATE=$1 HOLD_SECONDS=$HOLD_SECONDS \
    RATE_LIMIT_MAX=$LOAD_RATE_LIMIT docker compose --profile canary up --detach --wait --scale "reservations=$REPLICAS" >/dev/null
  ADMIN_TOKEN=$(admin_token)
  export ADMIN_TOKEN
  ok "canary release up (FAULT_ERROR_RATE=$1), weight $(weight)"
}

# Runs the purchase load and the canary analysis side by side; prints what happened.
run_phase() {
  local label=$1 previous current rolled_back=no started
  admin PUT /canary "{\"weight\":$WEIGHT}" >/dev/null
  echo "weight set to $WEIGHT%"
  previous=$(counts)
  started=$(date +%s)
  k6 purchases.js -e ITERATIONS="$PURCHASES" -e RATE="$RATE" -e LABEL="canary-$label" >"$RESULTS_DIR/canary-$label.log" 2>&1 &
  local k6_pid=$!
  while kill -0 "$k6_pid" 2>/dev/null; do
    sleep "$INTERVAL"
    current=$(counts)
    read -r s0 se0 c0 ce0 <<<"$previous"
    read -r s1 se1 c1 ce1 <<<"$current"
    verdict=$(python3 -c "
import sys
s, se, c, ce, threshold, minimum = map(float, sys.argv[1:])
srate = 100 * se / s if s else 0.0
crate = 100 * ce / c if c else 0.0
worse = c >= minimum and crate > srate + threshold
print(f\"{'ROLLBACK' if worse else 'ok'} stable {int(s)} req, {srate:.1f}% 5xx | canary {int(c)} req, {crate:.1f}% 5xx\")" \
      $((s1 - s0)) $((se1 - se0)) $((c1 - c0)) $((ce1 - ce0)) "$THRESHOLD" "$MIN_REQUESTS")
    echo "[t+$(($(date +%s) - started))s] $verdict"
    if [[ $verdict == ROLLBACK* && $rolled_back == no ]]; then
      admin PUT /canary '{"weight":0}' >/dev/null
      rolled_back="yes, $(($(date +%s) - started)) s after the weight went up"
      echo "rolled back: weight $(weight)"
    fi
    previous=$current
  done
  wait "$k6_pid" || true
  echo "rolled back: $rolled_back"
  ROLLED_BACK=$rolled_back
}

log 'context'
context

log "A. healthy canary at $WEIGHT%"
HOLD_SECONDS=$HOLD_SECONDS stack_up
reset_data
start_canary 0
before=$(counts)
run_phase healthy
read -r s0 se0 c0 ce0 <<<"$before"
read -r s1 se1 c1 ce1 <<<"$(counts)"
echo "totals: stable $((s1 - s0)) requests ($((se1 - se0)) 5xx), canary $((c1 - c0)) requests ($((ce1 - ce0)) 5xx); weight now $(weight)"
[ "$ROLLED_BACK" = no ] || fail 'a healthy canary was rolled back'
[ $((c1 - c0)) -gt 0 ] || fail 'the canary received no traffic'
ok 'healthy canary kept its weight'
"$ROOT/tests/resilience/saga-invariant.sh" --settle 120

log "B. bad canary (FAULT_ERROR_RATE=$BAD_FAULT_RATE) at $WEIGHT%"
reset_data
start_canary "$BAD_FAULT_RATE"
before=$(counts)
run_phase bad
read -r s0 se0 c0 ce0 <<<"$before"
read -r s1 se1 c1 ce1 <<<"$(counts)"
echo "totals: stable $((s1 - s0)) requests ($((se1 - se0)) 5xx), canary $((c1 - c0)) requests ($((ce1 - ce0)) 5xx); weight now $(weight)"
[ "$ROLLED_BACK" != no ] || fail 'the bad canary was not rolled back'
[ "$(weight)" = 0 ] || fail 'the weight is not 0 after the rollback'
after_rollback=$(counts)
k6 purchases.js -e ITERATIONS=50 -e RATE=10 -e LABEL=canary-after >/dev/null 2>&1 || true
read -r _ _ c2 _ <<<"$after_rollback"
read -r _ _ c3 _ <<<"$(counts)"
echo "requests to the canary after the rollback: $((c3 - c2))"
[ $((c3 - c2)) = 0 ] || fail 'the canary still receives traffic after the rollback'
ok 'bad canary rolled back automatically'
"$ROOT/tests/resilience/saga-invariant.sh" --settle 120

log 'removing the canary'
docker compose --profile canary rm --stop --force reservations-canary >/dev/null
HOLD_SECONDS=300 stack_up
