#!/usr/bin/env bash
# Criterion 3 (100% compensated): 1,000 purchases in 4 rounds of 250 with 30% declines,
# plus provider errors, a Reservations replica killed mid-charge and a slow provider that
# makes charges time out and opens the circuit. After each round the SAGA must settle every
# reservation and the invariant across both databases must hold.
#
# Rounds, because the seed has 360 seats: each round frees the seats again (reset_data).
source "$(dirname "$0")/../lib/common.sh"

PER_ROUND=${PER_ROUND:-250}
RATE=${RATE:-10}
SETTLE_SECONDS=${SETTLE_SECONDS:-240}
export REPLICAS=${REPLICAS:-3}
# Short holds, so purchases cut off by a failure expire within the run.
export HOLD_SECONDS=${HOLD_SECONDS:-30}

ROUNDS=(
  'declines|0.3|0|0'
  'declines and provider errors|0.3|0.1|0'
  # 1 s per charge keeps about 10 charges in flight, so the kill interrupts some of them.
  'declines and a replica killed mid-charge|0.3|0|1000'
  'declines and timeouts that open the circuit|0.3|0|0'
)

# Runs while k6 is buying: what each round does to the system.
disturb() {
  case $1 in
  3)
    sleep 8
    # The gateway reuses its connections, so kill the replica serving the most purchases.
    local victim
    victim=$(for i in $(seq 1 "$REPLICAS"); do
      local name="$COMPOSE_PROJECT_NAME-reservations-$i"
      printf '%s %s\n' "$(docker exec "$name" wget -qO- http://127.0.0.1:3002/metrics |
        awk '/^payment_calls_total\{/ {n += $NF} END {print n + 0}')" "$name"
    done | sort -rn | head -1 | cut -d' ' -f2)
    echo "[t+8s] docker kill $victim, the replica with the most charges"
    docker kill "$victim" >/dev/null
    sleep 10
    docker start "$victim" >/dev/null
    echo '[t+18s] replica started again'
    ;;
  4)
    sleep 5
    echo '[t+5s] provider latency 2500 ms (client timeout is 2000 ms)'
    payment_faults 0.3 0 2500
    sleep 8
    payment_faults 0.3 0 0
    echo '[t+13s] provider latency back to 0'
    ;;
  esac
}

log 'context'
context
HOLD_SECONDS=$HOLD_SECONDS stack_up
ADMIN_TOKEN=$(admin_token)
export ADMIN_TOKEN

failed=0
for i in "${!ROUNDS[@]}"; do
  round=$((i + 1))
  IFS='|' read -r name decline errors latency <<<"${ROUNDS[$i]}"
  log "round $round: $name ($PER_ROUND purchases at $RATE/s)"
  reset_data
  # Each replica keeps its breaker in memory: restart them so no round inherits an open or
  # half-open circuit from the previous one.
  docker compose restart reservations >/dev/null
  HOLD_SECONDS=$HOLD_SECONDS stack_up
  payment_faults "$decline" "$errors" "$latency"
  disturb "$round" &
  k6 purchases.js -e ITERATIONS="$PER_ROUND" -e RATE="$RATE" -e LABEL="criterion3-round$round" || true
  wait
  payment_faults 0 0 0
  file="$RESULTS_DIR/criterion3-round$round.json"
  for m in hold_201 hold_409 hold_other pay_200 pay_402 pay_202 pay_409 pay_circuit_open pay_other; do
    printf '%s=%s ' "$m" "$(k6_metric "$file" "$m")"
  done
  echo
  "$ROOT/tests/resilience/saga-invariant.sh" --settle "$SETTLE_SECONDS" || failed=1
done

[ "$failed" = 0 ] || fail 'the SAGA invariant failed in at least one round'
ok "all $((PER_ROUND * ${#ROUNDS[@]})) purchases settled and compensated"
