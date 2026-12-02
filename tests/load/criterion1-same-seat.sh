#!/usr/bin/env bash
# Criterion 1 (0 double sales): 1,000 concurrent attempts on one seat, spread over 3
# replicas of Reservations. Checks the k6 counts, the database and each replica's share.
source "$(dirname "$0")/../lib/common.sh"

ATTEMPTS=${ATTEMPTS:-1000}
SESSION=${SESSION:-c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603}
SEAT=${SEAT:-E6}
export REPLICAS=${REPLICAS:-3}

# Prints "held conflict" counted so far by replica $1 (counters only grow, so runs are diffed).
replica_counts() {
  docker compose exec -T --index "$1" reservations wget -qO- http://127.0.0.1:3002/metrics |
    awk '/^reservations_total\{/ && match($0, /outcome="[a-z_]+"/) {n[substr($0, RSTART + 9, RLENGTH - 10)] = $NF}
         END {printf "%d %d\n", n["held"], n["conflict"]}'
}

log 'context'
context
stack_up
reset_data
declare -A before
for i in $(seq 1 "$REPLICAS"); do before[$i]=$(replica_counts "$i"); done

log "k6: $ATTEMPTS attempts on seat $SEAT"
k6 criterion1-same-seat.js -e ATTEMPTS="$ATTEMPTS" -e SESSION="$SESSION" -e SEAT="$SEAT" || fail 'k6 thresholds failed'

log 'database'
holders=$(sql reservations "SELECT count(*) FROM reservations WHERE session_id = '$SESSION' AND '$SEAT' = ANY(seat_ids)")
seat=$(sql reservations "SELECT status || ' ' || (reservation_id IS NOT NULL) FROM session_seats WHERE session_id = '$SESSION' AND seat_id = '$SEAT'")
echo "reservations holding $SEAT: $holders; seat row: $seat"
[ "$holders" = 1 ] || fail "expected 1 reservation for $SEAT, found $holders"
[ "$seat" = 'HELD true' ] || fail "expected the seat HELD by a reservation, found '$seat'"
ok 'exactly one reservation holds the seat'

log 'attempts handled by each replica'
for i in $(seq 1 "$REPLICAS"); do
  read -r held0 conflict0 <<<"${before[$i]}"
  read -r held1 conflict1 <<<"$(replica_counts "$i")"
  echo "replica $i: held=$((held1 - held0)) conflict=$((conflict1 - conflict0))"
done
