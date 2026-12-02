#!/usr/bin/env bash
# P3 (gateway): missing, tampered, unsigned and expired tokens get 401; a user on an admin
# route gets 403; a burst above the limit gets 429, per user and per IP; and no internal
# service is reachable from outside the Compose network.
# Recreates the gateway with a low limit and short tokens, then restores the defaults.
# Restarting the gateway invalidates every token issued before.
source "$(dirname "$0")/../lib/common.sh"

LIMIT=${P3_RATE_LIMIT:-20}
TTL=${P3_TOKEN_TTL:-10}
failures=0

# expect CODE DESCRIPTION CURL_ARGS...
expect() {
  local want=$1 what=$2
  shift 2
  local got
  got=$(curl -sS -o /dev/null -w '%{http_code}' "$@")
  if [ "$got" = "$want" ]; then
    echo "ok   $what: $got"
  else
    echo "FAIL $what: expected $want, got $got"
    failures=$((failures + 1))
  fi
}

b64url() { python3 -c "import base64,sys; print(base64.urlsafe_b64encode(sys.argv[1].encode()).decode().rstrip('='))" "$1"; }

log 'context'
context
log "gateway with RATE_LIMIT_MAX=$LIMIT per minute and ${TTL}s tokens"
RATE_LIMIT_MAX=$LIMIT ACCESS_TOKEN_TTL_SECONDS=$TTL docker compose up --detach --wait gateway >/dev/null
docker compose exec -T redis redis-cli FLUSHDB >/dev/null # start with empty limit counters

SESSION=c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601
BODY="{\"sessionId\":\"$SESSION\",\"seatIds\":[\"A1\"]}"
token=$(new_user_token)
issued=$(date +%s)
IFS=. read -r header payload signature <<<"$token"

log '401 and 403'
expect 401 'reservation without a token' -X POST "$GATEWAY/api/reservations" -H 'content-type: application/json' -H 'idempotency-key: p3' -d "$BODY"
expect 401 'my reservations without a token' "$GATEWAY/api/reservations"
expect 401 'admin route without a token' "$GATEWAY/api/admin/payment/faults"
# Same signature, payload claiming the admin role.
forged=$(python3 -c "
import base64, json, sys
p = sys.argv[1] + '=' * (-len(sys.argv[1]) % 4)
claims = json.loads(base64.urlsafe_b64decode(p)); claims['role'] = 'admin'
print(base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('='))" "$payload")
expect 401 'payload changed to role admin' -H "authorization: Bearer $header.$forged.$signature" "$GATEWAY/api/admin/payment/faults"
expect 401 'payload changed, on a user route' -H "authorization: Bearer $header.$forged.$signature" "$GATEWAY/api/reservations"
expect 401 'signature changed' -H "authorization: Bearer $header.$payload.${signature:0:-4}AAAA" "$GATEWAY/api/reservations"
expect 401 'unsigned token (alg none)' -H "authorization: Bearer $(b64url '{"alg":"none","typ":"JWT"}').$forged." "$GATEWAY/api/reservations"
expect 403 'user token on an admin route' -H "authorization: Bearer $token" "$GATEWAY/api/admin/payment/faults"
expect 200 'valid token' -H "authorization: Bearer $token" "$GATEWAY/api/reservations"
sleep $((TTL + 2 - ($(date +%s) - issued)))
expect 401 "token after its ${TTL}s lifetime" -H "authorization: Bearer $token" "$GATEWAY/api/reservations"

log "429 above $LIMIT requests per minute"
burst() { for _ in $(seq 1 $((LIMIT + 5))); do curl -sS -o /dev/null -w '%{http_code}\n' "$@"; done | sort | uniq -c | xargs; }
user_token=$(new_user_token)
codes=$(burst -H "authorization: Bearer $user_token" "$GATEWAY/api/reservations")
echo "one user, $((LIMIT + 5)) requests: $codes"
# check CONDITION_COMMAND... -- DESCRIPTION
verdict() {
  if "${@:1:$#-1}"; then
    echo "ok   ${!#}"
  else
    echo "FAIL ${!#}"
    failures=$((failures + 1))
  fi
}
verdict test "$codes" = "$LIMIT 200 5 429" 'per-user limit'
codes=$(burst "$GATEWAY/api/catalog/movies")
echo "anonymous, same IP, $((LIMIT + 5)) requests: $codes"
verdict grep -q 429 <<<"$codes" 'per-IP limit'
retry=$(curl -sS -D - -o /dev/null "$GATEWAY/api/catalog/movies" | tr -d '\r' | sed -nE 's/^retry-after: //Ip')
verdict test -n "$retry" "429 carries Retry-After ($retry s)"

log 'internal services not reachable from the host'
for target in catalog:3001 reservations:3002 payment:3003 notifications:3004 postgres:5432 redis:6379 rabbitmq:5672; do
  service=${target%%:*}
  port=${target##*:}
  # An exposed but unpublished port prints ":0", so only a real host port counts.
  published=$(docker compose port "$service" "$port" 2>/dev/null || true)
  if [[ $published =~ :[1-9][0-9]*$ ]] || curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$port/"; then
    echo "FAIL $service:$port is reachable from the host"
    failures=$((failures + 1))
  else
    echo "ok   $service:$port not published"
  fi
done
expect 200 'only the gateway is published' "$GATEWAY/health"

log 'restoring the gateway defaults'
docker compose up --detach --wait gateway >/dev/null
[ "$failures" = 0 ] || fail "$failures check(s) failed"
ok 'every gateway check passed'
