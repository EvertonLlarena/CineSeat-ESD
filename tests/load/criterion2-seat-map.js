/* global __ENV */
// Criterion 2: the seat map answers with p95 < 300 ms for 200 VUs over 5 minutes while
// purchases change seats at the same time (each one invalidates the cached map).
// Run it with tests/load/criterion2-seat-map.sh, which also repeats it without the cache (E2).
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { BASE_URL, SESSIONS, TOTAL_SEATS, TREND_STATS, createUsers, hold, pay, seatAt, statusCounters, summary } from './lib.js';

const VUS = Number(__ENV.VUS || 200);
const DURATION = __ENV.DURATION || '5m';
// Pause between two reads of one VU, like a page refreshing its map.
const THINK_SECONDS = Number(__ENV.THINK_SECONDS || 1);
const PURCHASE_RATE = Number(__ENV.PURCHASE_RATE || 1);
const LABEL = __ENV.LABEL || 'criterion2-seat-map';

const purchases = statusCounters('purchase', [200]);

export const options = {
  setupTimeout: '5m',
  summaryTrendStats: TREND_STATS,
  scenarios: {
    readers: { executor: 'constant-vus', exec: 'readSeatMap', vus: VUS, duration: DURATION },
    // One purchase per second on distinct seats, so every one of them changes a map.
    buyers: {
      executor: 'constant-arrival-rate',
      exec: 'buySeat',
      rate: PURCHASE_RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 10,
      maxVUs: 50,
    },
  },
  thresholds: {
    'http_req_duration{scenario:readers}': ['p(95)<300'],
    'checks{scenario:readers}': ['rate>0.99'],
    'http_req_duration{scenario:buyers}': ['max>=0'],
  },
};

export function setup() {
  return { tokens: createUsers(20, 'c2'), run: Date.now() };
}

export function readSeatMap() {
  const session = SESSIONS[Math.floor(Math.random() * SESSIONS.length)];
  const res = http.get(`${BASE_URL}/api/catalog/sessions/${session}/seat-map`, { tags: { name: 'GET seat-map' } });
  check(res, { 'seat map 200': (r) => r.status === 200 });
  sleep(THINK_SECONDS * (0.5 + Math.random()));
}

export function buySeat(data) {
  const n = exec.scenario.iterationInTest;
  if (n >= TOTAL_SEATS) return; // every seat sold: stop buying
  const { sessionId, seatId } = seatAt(n);
  const token = data.tokens[n % data.tokens.length];
  const held = hold(token, sessionId, [seatId], `c2-${data.run}-${n}`);
  if (held.status !== 201) return purchases(held.status);
  purchases(pay(token, held.json('id')).status);
}

export function handleSummary(data) {
  return summary(LABEL, data);
}
