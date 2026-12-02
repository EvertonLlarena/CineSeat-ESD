# shellcheck shell=bash
# Shared helpers for the load and resilience scripts. Source it, do not run it.
#
# Every script drives the Compose stack from the repository root. Set COMPOSE_PROJECT_NAME
# to run against a stack other than the default "cineseat" one.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$ROOT"

export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-cineseat}
NETWORK="${COMPOSE_PROJECT_NAME}_default"
GATEWAY=${GATEWAY:-http://127.0.0.1:3000}
PROMETHEUS=${PROMETHEUS:-http://127.0.0.1:9090}
MAILPIT=${MAILPIT:-http://127.0.0.1:8025}
RABBITMQ_API=${RABBITMQ_API:-http://127.0.0.1:15672/api}
K6_IMAGE=${K6_IMAGE:-grafana/k6:2.4.0}
RESULTS_DIR=${RESULTS_DIR:-$ROOT/tests/results}
# Load tests must never meet the per-user and per-IP limit: a 429 would invalidate a run.
LOAD_RATE_LIMIT=${LOAD_RATE_LIMIT:-1000000}
mkdir -p "$RESULTS_DIR"

log() { printf '\n== %s\n' "$*"; }
ok() { echo "ok: $*"; }
fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# Brings the stack up in the load-test profile. Extra environment (CACHE_ENABLED, HOLD_SECONDS...)
# comes from the caller; Compose recreates only the services whose configuration changed.
stack_up() {
  local replicas=${REPLICAS:-1}
  RATE_LIMIT_MAX=$LOAD_RATE_LIMIT docker compose up --detach --wait --wait-timeout 180 --scale "reservations=$replicas" "$@" >/dev/null
  ok "stack up ($replicas reservations replica(s), rate limit $LOAD_RATE_LIMIT/min)"
}

# Runs SQL in one service database and prints unaligned, tuples-only output.
sql() {
  docker compose exec -T postgres psql -U "${POSTGRES_USER:-cineseat}" -d "$1" -AtX -v ON_ERROR_STOP=1 -c "$2"
}

# Frees every seat and clears reservations, payments and notification history.
# Users stay, so tokens keep working. Only for test stacks: this deletes data.
reset_data() {
  sql reservations "TRUNCATE reservations, outbox;
    UPDATE session_seats SET status = 'AVAILABLE', reservation_id = NULL, hold_expires_at = NULL, updated_at = now();" >/dev/null
  sql payment 'TRUNCATE payments;' >/dev/null
  sql notifications 'TRUNCATE processed_events;' >/dev/null
  docker compose exec -T redis redis-cli FLUSHDB >/dev/null
  ok 'test data reset (seats free, no reservations, payments or processed events)'
}

json() { python3 -c "import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1], {'d': d}))" "$1"; }

login() {
  curl -fsS -X POST "$GATEWAY/auth/login" -H 'content-type: application/json' \
    -d "{\"email\":\"$1\",\"password\":\"$2\"}" | json "d['accessToken']"
}

admin_token() { login "${ADMIN_EMAIL:-admin@cineseat.local}" "${ADMIN_PASSWORD:-cineseat-admin}"; }

# Registers a fresh user and prints its token.
new_user_token() {
  local email
  email="test-$(date +%s%N)-$RANDOM@example.com"
  curl -fsS -o /dev/null -X POST "$GATEWAY/auth/register" -H 'content-type: application/json' \
    -d "{\"email\":\"$email\",\"name\":\"Teste\",\"password\":\"test-password-1\"}"
  login "$email" test-password-1
}

# Calls an admin route through the gateway: admin METHOD PATH [JSON]
admin() {
  local token=${ADMIN_TOKEN:-$(admin_token)}
  local body=()
  [ $# -ge 3 ] && body=(-H 'content-type: application/json' -d "$3")
  curl -fsS -X "$1" "$GATEWAY/api/admin$2" -H "authorization: Bearer $token" "${body[@]}"
}

payment_faults() { admin PUT /payment/faults "{\"declineRate\":$1,\"errorRate\":$2,\"latencyMs\":$3}" >/dev/null; }

# Instant Prometheus query, printing the first value (or "nan" when there is none).
prom() {
  curl -fsS --get "$PROMETHEUS/api/v1/query" --data-urlencode "query=$1" |
    json "d['data']['result'][0]['value'][1] if d['data']['result'] else 'nan'"
}

# Runs a k6 script from tests/load inside the Compose network: k6 SCRIPT [k6 options...]
# The summary goes to stdout and to $RESULTS_DIR/<name>.json.
k6() {
  local script=$1
  shift
  docker run --rm -i --network "$NETWORK" --user "$(id -u):$(id -g)" \
    -v "$ROOT/tests/load:/scripts:ro" -v "$RESULTS_DIR:/results" \
    -e BASE_URL=http://gateway:3000 -e RESULTS=/results \
    "$K6_IMAGE" run --quiet "$@" "/scripts/$script"
}

# Prints a metric from a k6 summary file: k6_metric FILE METRIC [FIELD]
k6_metric() {
  python3 -c "
import json, sys
m = json.load(open(sys.argv[1]))['metrics'].get(sys.argv[2])
field = sys.argv[3]
print(0 if m is None else m['values'].get(field, 0))" "$1" "$2" "${3:-count}"
}

# Waits until a command prints the expected value: wait_for SECONDS EXPECTED COMMAND...
wait_for() {
  local timeout=$1 expected=$2
  shift 2
  local value=""
  for _ in $(seq 1 "$timeout"); do
    value=$("$@" 2>/dev/null || true)
    [ "$value" = "$expected" ] && return 0
    sleep 1
  done
  echo "timed out after ${timeout}s waiting for '$*' to be $expected (last: $value)" >&2
  return 1
}

# Context every result must record: commit, versions and hardware.
context() {
  echo "commit: $(git rev-parse --short HEAD)$(git diff --quiet || echo ' (with local changes)')"
  echo "docker: $(docker version --format '{{.Server.Version}}'), compose: $(docker compose version --short), k6 image: $K6_IMAGE"
  echo "cpu: $(lscpu | sed -nE 's/^Model name:\s+//p') ($(nproc) threads), memory: $(free -h | awk '/^Mem:/ {print $2}')"
  echo "os: $(. /etc/os-release && echo "$PRETTY_NAME"), kernel $(uname -r)"
}
