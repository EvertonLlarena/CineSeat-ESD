#!/usr/bin/env bash
# Criterion 2 (seat map p95 < 300 ms) and experiment E2 (how much the cache helps): the same
# k6 load with the cache on and off. Prometheus gives the cache hit ratio, the server-side
# p95 and how many seat-state reads reached Reservations.
source "$(dirname "$0")/../lib/common.sh"

MODES=${MODES:-cache nocache}
DURATION=${DURATION:-5m}
VUS=${VUS:-200}
export REPLICAS=${REPLICAS:-1}

log 'context'
context

for mode in $MODES; do
  enabled=true
  [ "$mode" = nocache ] && enabled=false
  log "run '$mode': CACHE_ENABLED=$enabled, $VUS VUs for $DURATION"
  CACHE_ENABLED=$enabled stack_up
  reset_data
  start=$(date +%s)
  status=0
  k6 criterion2-seat-map.js -e VUS="$VUS" -e DURATION="$DURATION" -e LABEL="criterion2-$mode" || status=$?
  sleep 10 # one more Prometheus scrape after the last request
  window="$(($(date +%s) - start))s"

  hits=$(prom "sum(increase(seatmap_requests_total{cache=\"hit\"}[$window]))")
  total=$(prom "sum(increase(seatmap_requests_total[$window]))")
  server_p95=$(prom "histogram_quantile(0.95, sum by (le) (increase(http_request_duration_seconds_bucket{service=\"catalog\",route=\"/sessions/:id/seat-map\"}[$window])))")
  build_p95=$(prom "histogram_quantile(0.95, sum by (le) (increase(seatmap_build_seconds_bucket[$window])))")
  state_reads=$(prom "sum(increase(http_request_duration_seconds_count{service=\"reservations\",route=\"/internal/sessions/:id/seats\"}[$window]))")
  python3 - "$mode" "$hits" "$total" "$server_p95" "$build_p95" "$state_reads" "$status" <<'EOF'
import sys
mode, hits, total, server, build, reads, status = sys.argv[1:]
f = lambda v: float(v) if v not in ('nan', 'NaN') else float('nan')
ratio = f(hits) / f(total) if f(total) else float('nan')
print(f"{mode}: k6 thresholds {'passed' if status == '0' else 'FAILED (exit ' + status + ')'}")
print(f"{mode}: cache hit ratio {ratio:.1%} ({f(hits):.0f} of {f(total):.0f} map requests)")
print(f"{mode}: catalog server p95 {f(server) * 1000:.1f} ms, map build p95 {f(build) * 1000:.1f} ms")
print(f"{mode}: seat-state reads that reached Reservations: {f(reads):.0f}")
EOF
done

# Leave the stack with the default configuration.
CACHE_ENABLED=true stack_up
