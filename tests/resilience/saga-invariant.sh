#!/usr/bin/env bash
# SAGA invariant across the Reservations and Payment databases (criterion 3):
#   - no CONFIRMED reservation without an APPROVED charge;
#   - no APPROVED charge without a CONFIRMED reservation (a compensated charge is REFUNDED);
#   - no reservation stuck in HELD or PAYMENT_PENDING after its deadline;
#   - seats agree with their reservations: SOLD only for CONFIRMED, HELD only for open ones.
# Usage: saga-invariant.sh [--settle SECONDS]  waits up to SECONDS for open reservations to finish.
source "$(dirname "$0")/../lib/common.sh"

settle=0
[ "${1:-}" = --settle ] && settle=${2:?--settle needs a number of seconds}

open_reservations() { sql reservations "SELECT count(*) FROM reservations WHERE status IN ('HELD', 'PAYMENT_PENDING')"; }
if [ "$settle" -gt 0 ]; then
  echo "waiting up to ${settle}s for open reservations to settle (now $(open_reservations))"
  wait_for "$settle" 0 open_reservations || echo 'some reservations are still open; checking anyway'
fi

reservations=$(sql reservations "SELECT id, status, coalesce(release_reason, '-'), (status IN ('HELD', 'PAYMENT_PENDING') AND expires_at < now() - interval '5 seconds') FROM reservations")
payments=$(sql payment 'SELECT reservation_id, status FROM payments')
seats=$(sql reservations "
  SELECT 'sold seat without a confirmed reservation', count(*) FROM session_seats s LEFT JOIN reservations r ON r.id = s.reservation_id
    WHERE s.status = 'SOLD' AND r.status IS DISTINCT FROM 'CONFIRMED'
  UNION ALL
  SELECT 'held seat without an open reservation', count(*) FROM session_seats s LEFT JOIN reservations r ON r.id = s.reservation_id
    WHERE s.status = 'HELD' AND r.status IS DISTINCT FROM 'HELD' AND r.status IS DISTINCT FROM 'PAYMENT_PENDING'
  UNION ALL
  SELECT 'seat still pointing at a released reservation', count(*) FROM session_seats s JOIN reservations r ON r.id = s.reservation_id
    WHERE r.status = 'RELEASED'
  UNION ALL
  SELECT 'confirmed reservation missing a sold seat', count(*) FROM reservations r, unnest(r.seat_ids) seat
    WHERE r.status = 'CONFIRMED' AND NOT EXISTS (SELECT 1 FROM session_seats s
      WHERE s.session_id = r.session_id AND s.seat_id = seat AND s.status = 'SOLD' AND s.reservation_id = r.id)")

python3 - "$reservations" "$payments" "$seats" <<'EOF'
import sys
from collections import Counter

rows = [line.split('|') for line in sys.argv[1].splitlines() if line]
charges = dict(line.split('|') for line in sys.argv[2].splitlines() if line)
seat_checks = [line.split('|') for line in sys.argv[3].splitlines() if line]
status = {r[0]: r[1] for r in rows}

print('reservations:', dict(Counter(r[1] if r[1] != 'RELEASED' else f'RELEASED/{r[2]}' for r in rows)))
print('charges:', dict(Counter(charges.values())))

violations = {
    'confirmed reservation without an approved charge': [i for i, s in status.items() if s == 'CONFIRMED' and charges.get(i) != 'APPROVED'],
    'approved charge without a confirmed reservation': [i for i, s in charges.items() if s == 'APPROVED' and status.get(i) != 'CONFIRMED'],
    'reservation stuck past its deadline': [r[0] for r in rows if r[3] == 't'],
}
for name, count in seat_checks:
    violations[name] = ['x'] * int(count)

failed = False
for name, ids in violations.items():
    print(f"{'ok  ' if not ids else 'FAIL'} {name}: {len(ids)}" + (f" (e.g. {ids[0]})" if ids and ids[0] != 'x' else ''))
    failed |= bool(ids)
sys.exit(1 if failed else 0)
EOF
