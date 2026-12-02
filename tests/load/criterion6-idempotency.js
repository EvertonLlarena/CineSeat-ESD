/* global __ENV */
// Criterion 6: 50 simultaneous resends of the same reservation request (same
// Idempotency-Key) create one reservation, and 50 simultaneous payments of it create one
// charge. Run it with tests/load/criterion6-idempotency.sh, which checks both databases.
import { check } from 'k6';
import { createUsers, hold, listReservations, pay, statusCounters, summary, TREND_STATS } from './lib.js';

const RESENDS = Number(__ENV.RESENDS || 50);
const SESSION = __ENV.SESSION || 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601';
const SEATS = (__ENV.SEATS || 'A1,A2').split(',');
const KEY = __ENV.KEY || `c6-${Date.now()}`;

const holds = statusCounters('hold', [200, 201]);
const payments = statusCounters('pay', [200, 202]);

export const options = {
  setupTimeout: '1m',
  summaryTrendStats: TREND_STATS,
  scenarios: {
    resend: { executor: 'per-vu-iterations', exec: 'resend', vus: RESENDS, iterations: 1, maxDuration: '1m' },
    pay: { executor: 'per-vu-iterations', exec: 'payAtOnce', vus: RESENDS, iterations: 1, startTime: '15s', maxDuration: '1m' },
  },
  thresholds: {
    hold_201: ['count==1'],
    hold_200: [`count==${RESENDS - 1}`],
    hold_other: ['count==0'],
    pay_other: ['count==0'],
    checks: ['rate==1'],
  },
};

export function setup() {
  return { token: createUsers(1, 'c6')[0] };
}

// Every VU sends the very same request: same user, same key, same seats.
export function resend(data) {
  const res = hold(data.token, SESSION, SEATS, KEY);
  holds(res.status);
  check(res, { 'same reservation for every resend': (r) => r.status === 200 || r.status === 201 });
}

// Every VU pays the same reservation at the same moment.
export function payAtOnce(data) {
  const id = listReservations(data.token).json('reservations.0.id');
  const res = pay(data.token, id);
  payments(res.status);
  check(res, { 'payment confirmed or in progress': (r) => r.status === 200 || r.status === 202 });
}

export function handleSummary(data) {
  return summary('criterion6-idempotency', data);
}
