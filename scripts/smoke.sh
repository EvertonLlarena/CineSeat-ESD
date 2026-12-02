#!/usr/bin/env bash
# Checks a running stack: every service healthy and scraped by Prometheus.
set -euo pipefail

services=(gateway:3000 catalog:3001 reservations:3002 payment:3003 notifications:3004)

for entry in "${services[@]}"; do
  name=${entry%%:*}
  port=${entry##*:}
  docker compose exec -T "$name" wget -qO- "http://127.0.0.1:$port/health" | grep -q '"status":"ok"'
  echo "ok: $name /health"
done

curl -fsS http://127.0.0.1:3000/health | grep -q '"service":"gateway"'
echo "ok: gateway published on localhost"

movies=$(curl -fsS http://127.0.0.1:3000/api/catalog/movies | grep -o '"title"' | wc -l)
[ "$movies" -ge 1 ] || { echo "fail: catalog returned no movies through the gateway" >&2; exit 1; }
echo "ok: catalog lists $movies movies through the gateway"

email="smoke-$(date +%s%N)@example.com"
curl -fsS -o /dev/null -X POST http://127.0.0.1:3000/auth/register -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"name\":\"Smoke\",\"password\":\"smoke-test-1\"}"
token=$(curl -fsS -X POST http://127.0.0.1:3000/auth/login -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"smoke-test-1\"}" | sed -nE 's/.*"accessToken":"([^"]+)".*/\1/p')
[ -n "$token" ] || { echo "fail: login returned no token" >&2; exit 1; }
echo "ok: register and login through the gateway"

# Buy one seat end to end. Earlier runs may have sold seats, so try a few at random.
session=c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601
reservation=""
for _ in $(seq 1 20); do
  seat="$(echo ABCDEFGHIJ | cut -c$((RANDOM % 10 + 1)))$((RANDOM % 12 + 1))"
  body=$(curl -sS -X POST http://127.0.0.1:3000/api/reservations -H "authorization: Bearer $token" \
    -H 'content-type: application/json' -H "idempotency-key: smoke-$seat-$RANDOM" \
    -d "{\"sessionId\":\"$session\",\"seatIds\":[\"$seat\"]}")
  reservation=$(echo "$body" | sed -nE 's/.*"id":"([^"]+)".*"status":"HELD".*/\1/p')
  [ -n "$reservation" ] && break
done
[ -n "$reservation" ] || { echo "fail: could not hold any seat" >&2; exit 1; }
curl -fsS -X POST "http://127.0.0.1:3000/api/reservations/$reservation/pay" -H "authorization: Bearer $token" \
  | grep -q '"status":"CONFIRMED"' || { echo "fail: payment did not confirm the reservation" >&2; exit 1; }
echo "ok: held seat $seat and confirmed the purchase through the gateway"

curl -fsS http://127.0.0.1:3000/ | grep -q '<div id="root">' || { echo "fail: the web app is not served" >&2; exit 1; }
echo "ok: web app served by the gateway"

curl -fsS "http://127.0.0.1:3000/api/catalog/sessions/$session/seat-map" | grep -q "\"id\":\"$seat\",\"number\":[0-9]*,\"status\":\"SOLD\"" \
  || { echo "fail: the seat map does not show seat $seat as sold" >&2; exit 1; }
echo "ok: seat map shows seat $seat as sold"

for _ in $(seq 1 30); do
  curl -fsS "http://127.0.0.1:8025/api/v1/search?query=to:$email" | grep -q 'Reserva confirmada' && { echo "ok: confirmation e-mail delivered"; break; }
  sleep 1
done
curl -fsS "http://127.0.0.1:8025/api/v1/search?query=to:$email" | grep -q 'Reserva confirmada' || { echo "fail: no confirmation e-mail" >&2; exit 1; }

for _ in $(seq 1 30); do
  # Zero matches is expected while Prometheus discovers the services, so it must not abort the script.
  up=$({ curl -fsS http://127.0.0.1:9090/api/v1/targets || true; } | { grep -o '"health":"up"' || true; } | wc -l)
  [ "$up" -ge "${#services[@]}" ] && { echo "ok: Prometheus scraping $up targets"; exit 0; }
  sleep 2
done

echo "fail: Prometheus scraping $up of ${#services[@]} targets" >&2
exit 1
