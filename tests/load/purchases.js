/* global __ENV */
// Purchase load: ITERATIONS purchases at RATE per second, each on its own seat (hold, then
// pay unless PAY=false). The scenario scripts set the faults around it and check the
// databases afterwards: criterion 3, criterion 4 and the broker outage (P1).
import exec from 'k6/execution';
import { TOTAL_SEATS, TREND_STATS, createUsers, hold, pay, seatAt, statusCounters, summary } from './lib.js';

const ITERATIONS = Math.min(Number(__ENV.ITERATIONS || 250), TOTAL_SEATS);
const RATE = Number(__ENV.RATE || 10);
const PAY = (__ENV.PAY || 'true') !== 'false';
const LABEL = __ENV.LABEL || 'purchases';

const holds = statusCounters('hold', [201, 409]);
// 503 from the reservation service means "circuit open"; a 5xx from the gateway because a
// replica died mid-request is counted apart, as pay_other.
const payments = statusCounters('pay', [200, 202, 402, 409, 'circuit_open']);

export const options = {
  setupTimeout: '5m',
  summaryTrendStats: TREND_STATS,
  scenarios: {
    purchases: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: `${Math.ceil(ITERATIONS / RATE)}s`,
      preAllocatedVUs: Math.max(RATE * 3, 10),
      maxVUs: Math.max(RATE * 20, 50),
    },
  },
  thresholds: {
    'http_req_duration{name:POST /api/reservations}': ['max>=0'],
    'http_req_duration{name:POST /api/reservations/:id/pay}': ['max>=0'],
  },
};

export function setup() {
  return { tokens: createUsers(Number(__ENV.USERS || 25), 'buy'), run: Date.now() };
}

export default function (data) {
  const n = exec.scenario.iterationInTest;
  if (n >= ITERATIONS) return;
  const { sessionId, seatId } = seatAt(n);
  const token = data.tokens[n % data.tokens.length];
  const held = hold(token, sessionId, [seatId], `buy-${data.run}-${n}`);
  holds(held.status);
  if (held.status !== 201 || !PAY) return;
  const res = pay(token, held.json('id'));
  const circuitOpen = res.status === 503 && (res.body || '').includes('payment_unavailable');
  payments(circuitOpen ? 'circuit_open' : res.status);
}

export function handleSummary(data) {
  return summary(LABEL, data);
}
