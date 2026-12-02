#!/usr/bin/env bash
# P2 (retry and DLQ): the e-mail provider fails for a while, then for good.
#   A. temporary failure: the message is retried and the e-mail is sent once;
#   B. permanent failure: after 3 retries the message lands in the DLQ; once the provider
#      is back, a replay sends it, and a duplicate delivery sends no second e-mail.
# The retry delays are shortened (P2_RETRY_DELAYS) so the run takes seconds; the default
# topology is 5 s, 30 s and 2 min. The script restores it at the end.
source "$(dirname "$0")/../lib/common.sh"

DELAYS=${P2_RETRY_DELAYS:-2000,4000,8000}
SESSION=c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603
MAIN_QUEUE=notifications.reservation-events
DLQ=notifications.dlq
RABBIT_AUTH="${RABBITMQ_USER:-cineseat}:${RABBITMQ_PASSWORD:-cineseat}"

rabbit() { curl -fsS -u "$RABBIT_AUTH" -H 'content-type: application/json' "$@"; }
dlq_depth() { admin GET /notifications/status | json "d['dlqDepth']"; }
failure_rate() { admin PUT /notifications/faults "{\"failureRate\":$1}" >/dev/null; }
# Counter notifications_total{result=$1}.
handled() {
  docker compose exec -T notifications wget -qO- http://127.0.0.1:3004/metrics |
    awk -v r="$1" '/^notifications_total\{/ && $0 ~ "result=\"" r "\"" {n = $NF} END {print n + 0}'
}
emails_to() { curl -fsS --get "$MAILPIT/api/v1/search" --data-urlencode "query=to:$1" | json "d['messages_count']"; }

# Buys one seat with a new user and prints the user's e-mail.
buy() {
  local email token id
  email="p2-$(date +%s%N)@example.com"
  curl -fsS -o /dev/null -X POST "$GATEWAY/auth/register" -H 'content-type: application/json' \
    -d "{\"email\":\"$email\",\"name\":\"Teste P2\",\"password\":\"test-password-1\"}"
  token=$(login "$email" test-password-1)
  id=$(curl -fsS -X POST "$GATEWAY/api/reservations" -H "authorization: Bearer $token" -H 'content-type: application/json' \
    -H "idempotency-key: p2-$1" -d "{\"sessionId\":\"$SESSION\",\"seatIds\":[\"$1\"]}" | json "d['id']")
  curl -fsS -o /dev/null -X POST "$GATEWAY/api/reservations/$id/pay" -H "authorization: Bearer $token"
  echo "$email"
}

log 'context'
context
log "notifications with retry delays $DELAYS ms"
RETRY_DELAYS_MS=$DELAYS stack_up
reset_data
ADMIN_TOKEN=$(admin_token)
export ADMIN_TOKEN
rabbit -X DELETE "$RABBITMQ_API/queues/%2F/$DLQ/contents" >/dev/null
retried0=$(handled retried) dead0=$(handled dead_lettered) dup0=$(handled duplicate)

log 'A. temporary failure'
failure_rate 1
email=$(buy A1)
wait_for 30 $((retried0 + 1)) handled retried || fail 'the first failure was not retried'
echo "first attempt failed and went to the retry queue; provider back"
failure_rate 0
wait_for 30 1 emails_to "$email" || fail 'the retried e-mail never arrived'
sleep 3
echo "e-mails to $email: $(emails_to "$email"); DLQ depth: $(dlq_depth)"
[ "$(emails_to "$email")" = 1 ] && [ "$(dlq_depth)" = 0 ] || fail 'expected exactly 1 e-mail and an empty DLQ'
ok 'sent once after a retry'

log 'B. permanent failure'
retried0=$(handled retried)
failure_rate 1
email=$(buy A2)
wait_for 60 1 dlq_depth || fail 'the message never reached the DLQ'
echo "retries: $(($(handled retried) - retried0)); dead-lettered: $(($(handled dead_lettered) - dead0)); e-mails so far: $(emails_to "$email")"
[ $(($(handled retried) - retried0)) = 3 ] || fail 'expected 3 retries before the DLQ'
message=$(rabbit -X POST "$RABBITMQ_API/queues/%2F/$DLQ/get" -d '{"count":1,"ackmode":"ack_requeue_true","encoding":"auto"}')
echo "$message" | json "'DLQ message: last error ' + repr(d[0]['properties']['headers'].get('x-last-error')) + ', attempts ' + str(d[0]['properties']['headers'].get('x-attempt'))"

failure_rate 0
echo "replay: $(admin POST /notifications/dlq/replay)"
wait_for 30 1 emails_to "$email" || fail 'the replayed e-mail never arrived'
ok "replayed from the DLQ and sent; DLQ depth now $(dlq_depth)"

log 'B. the same event delivered again'
python3 -c "
import json, sys
m = json.loads(sys.argv[1])[0]
print(json.dumps({'properties': {'message_id': m['properties'].get('message_id'), 'content_type': 'application/json'},
                  'routing_key': sys.argv[2], 'payload': m['payload'], 'payload_encoding': 'string'}))" "$message" "$MAIN_QUEUE" |
  rabbit -X POST "$RABBITMQ_API/exchanges/%2F/amq.default/publish" -d @- >/dev/null
wait_for 30 $((dup0 + 1)) handled duplicate || fail 'the duplicate was not recognised'
sleep 2
echo "e-mails to $email after the duplicate: $(emails_to "$email")"
[ "$(emails_to "$email")" = 1 ] || fail 'the duplicate sent a second e-mail'
ok 'duplicate discarded, still one e-mail'

log 'restoring the default retry delays'
stack_up
