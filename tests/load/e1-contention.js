/* global __ENV */
// Experiment E1, sustained contention: VUS users keep asking for pairs of seats in a small
// hot area for DURATION. Holds last a couple of seconds (HOLD_SECONDS on Reservations), so
// seats keep coming back and every strategy is measured under the same steady conflict.
// Run it with tests/load/e1-lock-strategies.sh, which checks the database afterwards.
import exec from 'k6/execution';
import { check } from 'k6';
import { SESSIONS, TREND_STATS, createUsers, hold, statusCounters, summary } from './lib.js';

const VUS = Number(__ENV.VUS || 100);
const DURATION = __ENV.DURATION || '60s';
const ROWS = (__ENV.HOT_ROWS || 'AB').split('');
const SEATS_PER_ROW = Number(__ENV.HOT_SEATS_PER_ROW || 10);
const LABEL = __ENV.LABEL || 'e1-contention';

const count = statusCounters('attempt', [201, 409]);

export const options = {
  setupTimeout: '5m',
  summaryTrendStats: TREND_STATS,
  scenarios: { contention: { executor: 'constant-vus', vus: VUS, duration: DURATION } },
  thresholds: {
    attempt_other: ['count==0'],
    'http_req_duration{name:POST /api/reservations}': ['max>=0'],
  },
};

export function setup() {
  return { tokens: createUsers(50, 'e1'), run: Date.now() };
}

export default function (data) {
  const row = ROWS[Math.floor(Math.random() * ROWS.length)];
  const first = 1 + Math.floor(Math.random() * (SEATS_PER_ROW - 1));
  const token = data.tokens[exec.vu.idInTest % data.tokens.length];
  const res = hold(token, SESSIONS[0], [`${row}${first}`, `${row}${first + 1}`], `e1-${data.run}-${exec.vu.idInTest}-${exec.vu.iterationInScenario}`);
  count(res.status);
  check(res, { 'held (201) or taken (409)': (r) => r.status === 201 || r.status === 409 });
}

export function handleSummary(data) {
  return summary(LABEL, data);
}
