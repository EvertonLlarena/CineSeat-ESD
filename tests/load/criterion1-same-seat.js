/* global __ENV, __VU */
// Criterion 1: N concurrent attempts on the same seat. Exactly one may win; every other
// attempt must get 409, and none may fail with 5xx. Run it with tests/load/criterion1-same-seat.sh.
import { check } from 'k6';
import { createUsers, hold, statusCounters, summary, TREND_STATS } from './lib.js';

const ATTEMPTS = Number(__ENV.ATTEMPTS || 1000);
const USERS = Number(__ENV.USERS || 200);
const SESSION = __ENV.SESSION || 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603';
const SEAT = __ENV.SEAT || 'E6';

const count = statusCounters('attempt', [201, 409]);

export const options = {
  setupTimeout: '10m',
  summaryTrendStats: TREND_STATS,
  scenarios: {
    // Every VU fires once, as soon as setup() ends: ATTEMPTS requests at the same moment.
    race: { executor: 'per-vu-iterations', vus: ATTEMPTS, iterations: 1, maxDuration: '2m' },
  },
  thresholds: {
    attempt_201: ['count==1'],
    attempt_409: [`count==${ATTEMPTS - 1}`],
    attempt_other: ['count==0'],
    // Reported, not judged: latency of the attempts alone, without the setup logins.
    'http_req_duration{name:POST /api/reservations}': ['max>=0'],
  },
};

export function setup() {
  return { tokens: createUsers(USERS, 'c1'), run: Date.now() };
}

export default function (data) {
  // Users are shared by several VUs, each with its own idempotency key: separate attempts.
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  const res = hold(token, SESSION, [SEAT], `c1-${data.run}-${__VU}`);
  count(res.status);
  check(res, { 'won (201) or lost (409)': (r) => r.status === 201 || r.status === 409 });
}

export function handleSummary(data) {
  return summary('criterion1-same-seat', data);
}
