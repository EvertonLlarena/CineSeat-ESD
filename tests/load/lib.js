/* global __ENV */
// Shared helpers for the k6 scenarios. Every request goes through the gateway, like a browser's.
import http from 'k6/http';
import { fail } from 'k6';
import { Counter } from 'k6/metrics';

export const BASE_URL = __ENV.BASE_URL || 'http://gateway:3000';
const RESULTS = __ENV.RESULTS || '/results';

// The seed in packages/contracts: 3 sessions with 10 rows (A-J) of 12 seats.
export const SESSIONS = [
  'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601',
  'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f602',
  'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603',
];
const ROWS = 'ABCDEFGHIJ';
const SEATS_PER_ROW = 12;
export const SEATS_PER_SESSION = ROWS.length * SEATS_PER_ROW;
export const TOTAL_SEATS = SESSIONS.length * SEATS_PER_SESSION;

export const TREND_STATS = ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'];

/** The n-th seat of the seed, session by session, so distinct n never compete for a seat. */
export function seatAt(n) {
  const index = n % TOTAL_SEATS;
  const inSession = index % SEATS_PER_SESSION;
  return {
    sessionId: SESSIONS[Math.floor(index / SEATS_PER_SESSION)],
    seatId: `${ROWS[Math.floor(inSession / SEATS_PER_ROW)]}${(inSession % SEATS_PER_ROW) + 1}`,
  };
}

const JSON_HEADERS = { 'content-type': 'application/json' };

/**
 * Registers and logs in `count` users and returns their tokens. Passwords use scrypt, which
 * is slow on purpose, so users are created in small parallel batches during setup().
 */
export function createUsers(count, label) {
  const run = `${label}-${Date.now()}`;
  const batchSize = Number(__ENV.USER_BATCH || 10);
  const params = { headers: JSON_HEADERS, tags: { name: 'setup' } };
  const tokens = [];
  for (let start = 0; start < count; start += batchSize) {
    const users = [];
    for (let i = start; i < Math.min(start + batchSize, count); i++) {
      users.push({ email: `${run}-${i}@example.com`, name: 'Carga', password: 'load-test-password' });
    }
    const registered = http.batch(users.map((user) => ['POST', `${BASE_URL}/auth/register`, JSON.stringify(user), params]));
    registered.forEach((r) => r.status === 201 || fail(`register answered ${r.status}: ${r.body}`));
    const logged = http.batch(
      users.map((user) => ['POST', `${BASE_URL}/auth/login`, JSON.stringify({ email: user.email, password: user.password }), params]),
    );
    logged.forEach((r) => (r.status === 200 ? tokens.push(r.json('accessToken')) : fail(`login answered ${r.status}`)));
  }
  return tokens;
}

function auth(token, extra = {}) {
  return { authorization: `Bearer ${token}`, ...extra };
}

/** POST /api/reservations. Every answer the API documents counts as expected. */
export function hold(token, sessionId, seatIds, idempotencyKey) {
  return http.post(`${BASE_URL}/api/reservations`, JSON.stringify({ sessionId, seatIds }), {
    headers: auth(token, { ...JSON_HEADERS, 'idempotency-key': idempotencyKey }),
    tags: { name: 'POST /api/reservations' },
    responseCallback: http.expectedStatuses(200, 201, 409),
  });
}

/** POST /api/reservations/:id/pay, which answers 200, 202, 402, 409 or 503 by design. */
export function pay(token, reservationId) {
  return http.post(`${BASE_URL}/api/reservations/${reservationId}/pay`, null, {
    headers: auth(token),
    tags: { name: 'POST /api/reservations/:id/pay' },
    responseCallback: http.expectedStatuses(200, 202, 402, 409, 503),
  });
}

export function listReservations(token) {
  return http.get(`${BASE_URL}/api/reservations`, { headers: auth(token), tags: { name: 'GET /api/reservations' } });
}

/**
 * One counter per HTTP status (prefix_201, prefix_409...) plus prefix_other, so the summary
 * shows how every request ended. Call it in the init context.
 */
export function statusCounters(prefix, statuses) {
  const counters = Object.fromEntries(statuses.map((s) => [s, new Counter(`${prefix}_${s}`)]));
  const other = new Counter(`${prefix}_other`);
  return (status) => (counters[status] || other).add(1);
}

/** handleSummary: a short text summary on stdout and the full data in RESULTS/<name>.json. */
export function summary(name, data) {
  const lines = [`\n${name}`];
  for (const key of Object.keys(data.metrics).sort()) {
    const { type, values, thresholds } = data.metrics[key];
    let text;
    if (type === 'counter') text = `${values.count}`;
    else if (type === 'rate') text = `${(values.rate * 100).toFixed(2)}% (${values.passes} of ${values.passes + values.fails})`;
    else if (type === 'trend') {
      text = ['med', 'p(95)', 'p(99)', 'max'].map((s) => `${s}=${(values[s] ?? 0).toFixed(1)}ms`).join(' ');
    } else continue;
    const verdicts = Object.entries(thresholds || {}).map(([rule, r]) => `${r.ok ? 'ok' : 'FAILED'} [${rule}]`);
    lines.push(`  ${key}: ${text}${verdicts.length ? '  ' + verdicts.join(' ') : ''}`);
  }
  return { stdout: `${lines.join('\n')}\n`, [`${RESULTS}/${name}.json`]: JSON.stringify(data, null, 1) };
}
