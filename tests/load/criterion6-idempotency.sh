#!/usr/bin/env bash
# Criterion 6 (idempotency): 50 simultaneous resends with one Idempotency-Key, then 50
# simultaneous payments. Expected: 1 reservation in Reservations and 1 charge in Payment.
source "$(dirname "$0")/../lib/common.sh"

KEY="c6-$(date +%s%N)"
SESSION=c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601
export REPLICAS=${REPLICAS:-3}

log 'context'
context
stack_up
reset_data

log "k6: 50 resends with key $KEY, then 50 payments"
k6 criterion6-idempotency.js -e KEY="$KEY" -e SESSION="$SESSION" || fail 'k6 thresholds failed'

log 'database'
reservations=$(sql reservations "SELECT count(*) FROM reservations WHERE idempotency_key = '$KEY'")
state=$(sql reservations "SELECT status || ' ' || id FROM reservations WHERE idempotency_key = '$KEY'")
echo "reservations with the key: $reservations ($state)"
[ "$reservations" = 1 ] || fail "expected 1 reservation, found $reservations"
id=${state#* }
charges=$(sql payment "SELECT count(*) || ' ' || coalesce(string_agg(status, ','), '-') FROM payments WHERE reservation_id = '$id'")
echo "charges for the reservation: $charges"
[ "${charges%% *}" = 1 ] || fail "expected 1 charge, found ${charges%% *}"
[ "${state%% *}" = CONFIRMED ] || fail "expected the reservation CONFIRMED, found ${state%% *}"
ok '1 reservation, 1 charge, reservation confirmed'
