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
curl -fsS -X POST http://127.0.0.1:3000/auth/login -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"smoke-test-1\"}" | grep -q '"accessToken"'
echo "ok: register and login through the gateway"

for _ in $(seq 1 30); do
  # Zero matches is expected while Prometheus discovers the services, so it must not abort the script.
  up=$({ curl -fsS http://127.0.0.1:9090/api/v1/targets || true; } | { grep -o '"health":"up"' || true; } | wc -l)
  [ "$up" -ge "${#services[@]}" ] && { echo "ok: Prometheus scraping $up targets"; exit 0; }
  sleep 2
done

echo "fail: Prometheus scraping $up of ${#services[@]} targets" >&2
exit 1
