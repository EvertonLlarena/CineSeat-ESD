import { randomUUID } from 'node:crypto';
import type { Pool } from '@cineseat/service-kit';
import type { TestDatabase } from '@cineseat/service-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { FakePayments, SESSION, SESSION_2, createIdentity, setupDatabase } from './helpers.js';

let database: TestDatabase;
let pool: Pool;
let replicaPool: Pool;
let identity: Awaited<ReturnType<typeof createIdentity>>;
let app: ReturnType<typeof buildApp>;
let replica: ReturnType<typeof buildApp>;

beforeAll(async () => {
  ({ database, pool } = await setupDatabase());
  const { createPool } = await import('@cineseat/service-kit');
  replicaPool = createPool(database.url, 30);
  identity = await createIdentity();
  app = buildApp({ pool, keys: identity.keys, payments: new FakePayments(), logger: false });
  // A second instance with its own connection pool stands in for another replica.
  replica = buildApp({ pool: replicaPool, keys: identity.keys, payments: new FakePayments(), logger: false });
});

afterAll(async () => {
  await Promise.all([app.close(), replica.close()]);
  await Promise.all([pool.end(), replicaPool.end()]);
  await database.drop();
});

function reserve(token: string, seatIds: string[], options: { key?: string; sessionId?: string; target?: typeof app } = {}) {
  return (options.target ?? app).inject({
    method: 'POST',
    url: '/reservations',
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': options.key ?? randomUUID() },
    payload: { sessionId: options.sessionId ?? SESSION, seatIds },
  });
}

async function seatStatus(seatId: string, sessionId = SESSION) {
  const { rows } = await pool.query('SELECT status FROM session_seats WHERE session_id = $1 AND seat_id = $2', [sessionId, seatId]);
  return rows[0]?.status;
}

describe('creating a reservation', () => {
  it('requires a token', async () => {
    const response = await app.inject({ method: 'POST', url: '/reservations', payload: {} });
    expect(response.statusCode).toBe(401);
  });

  it('requires an idempotency key and a valid body', async () => {
    const token = await identity.tokenFor();
    const noKey = await app.inject({
      method: 'POST',
      url: '/reservations',
      headers: { authorization: `Bearer ${token}` },
      payload: { sessionId: SESSION, seatIds: ['A1'] },
    });
    expect(noKey.statusCode).toBe(400);
    expect((await reserve(token, ['Z9'])).statusCode).toBe(400);
    expect((await reserve(token, ['A1'], { sessionId: randomUUID() })).statusCode).toBe(404);
  });

  it('holds the seats, prices them and records a seat.held event', async () => {
    const response = await reserve(await identity.tokenFor(), ['A2', 'A1']);

    expect(response.statusCode).toBe(201);
    const reservation = response.json();
    expect(reservation).toMatchObject({ status: 'HELD', seatIds: ['A1', 'A2'], amountCents: 6400 });
    expect(await seatStatus('A1')).toBe('HELD');
    const { rows } = await pool.query("SELECT payload FROM outbox WHERE payload->>'reservationId' = $1", [reservation.id]);
    expect(rows.map((r) => r.payload.type)).toEqual(['seat.held']);
  });

  it('ends the seat hold exactly when the reservation expires', async () => {
    // The seat used to get a millisecond-truncated copy of the deadline, so it could be taken
    // by someone else up to 1 ms before its reservation expired (found by experiment E1).
    const { id } = (await reserve(await identity.tokenFor(), ['H1', 'H2'])).json();
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM session_seats s JOIN reservations r ON r.id = s.reservation_id
       WHERE r.id = $1 AND s.hold_expires_at = r.expires_at`,
      [id],
    );
    expect(rows[0].n).toBe(2);
  });
});

describe('concurrency (criterion 1)', () => {
  it('lets exactly one of 100 concurrent attempts across two replicas hold a seat', async () => {
    const tokens = await Promise.all(Array.from({ length: 100 }, () => identity.tokenFor()));
    const responses = await Promise.all(tokens.map((token, i) => reserve(token, ['E5'], { target: i % 2 ? replica : app })));

    const statuses = responses.map((r) => r.statusCode);
    const unexpected = responses.filter((r) => ![201, 409].includes(r.statusCode)).map((r) => `${r.statusCode} ${r.body}`);
    expect(unexpected).toEqual([]);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(99);
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM reservations WHERE status = 'HELD' AND session_id = $1 AND 'E5' = ANY(seat_ids)",
      [SESSION],
    );
    expect(rows[0].n).toBe(1);
  });

  it('holds all requested seats or none', async () => {
    await reserve(await identity.tokenFor(), ['B2']);
    const response = await reserve(await identity.tokenFor(), ['B1', 'B2']);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'seat_unavailable', seatId: 'B2' });
    expect(await seatStatus('B1')).toBe('AVAILABLE');
  });

  it('does not deadlock when requests ask for the same seats in opposite order', async () => {
    const tokens = await Promise.all(Array.from({ length: 40 }, () => identity.tokenFor()));
    const responses = await Promise.all(tokens.map((token, i) => reserve(token, i % 2 ? ['C1', 'C2'] : ['C2', 'C1'])));

    expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.statusCode === 409)).toHaveLength(39);
  });
});

describe('idempotency (criterion 6)', () => {
  it('turns 30 concurrent retries with one key into a single reservation', async () => {
    const userId = randomUUID();
    const token = await identity.tokenFor({ id: userId });
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 30 }, (_, i) => reserve(token, ['D1'], { key, target: i % 2 ? replica : app })));

    expect(responses.every((r) => r.statusCode === 201 || r.statusCode === 200)).toBe(true);
    expect(new Set(responses.map((r) => r.json().id)).size).toBe(1);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM reservations WHERE user_id = $1', [userId]);
    expect(rows[0].n).toBe(1);
  });

  it('refuses a reused key with a different request', async () => {
    const token = await identity.tokenFor();
    const key = randomUUID();
    await reserve(token, ['D3'], { key });
    expect((await reserve(token, ['D4'], { key })).statusCode).toBe(422);
  });
});

describe('expiry', () => {
  it('frees an expired hold for others before the sweeper runs', async () => {
    const shortHolds = buildApp({ pool, keys: identity.keys, payments: new FakePayments(), holdSeconds: 1, logger: false });
    await reserve(await identity.tokenFor(), ['F1'], { sessionId: SESSION_2, target: shortHolds });
    await new Promise((resolve) => setTimeout(resolve, 1200));

    const seats = (await app.inject({ url: `/internal/sessions/${SESSION_2}/seats` })).json().seats;
    expect(seats.find((s: { id: string }) => s.id === 'F1').status).toBe('AVAILABLE');
    expect((await reserve(await identity.tokenFor(), ['F1'], { sessionId: SESSION_2 })).statusCode).toBe(201);
    await shortHolds.close();
  });
});

describe('reading reservations', () => {
  it('shows a reservation to its owner and to admins only', async () => {
    const ownerId = randomUUID();
    const owner = await identity.tokenFor({ id: ownerId });
    const { id } = (await reserve(owner, ['G1'])).json();
    const get = async (token: string) => app.inject({ url: `/reservations/${id}`, headers: { authorization: `Bearer ${token}` } });

    expect((await get(owner)).statusCode).toBe(200);
    expect((await get(await identity.tokenFor())).statusCode).toBe(404);
    expect((await get(await identity.tokenFor({ role: 'admin' }))).statusCode).toBe(200);

    const list = await app.inject({ url: '/reservations', headers: { authorization: `Bearer ${owner}` } });
    expect(list.json().reservations.map((r: { id: string }) => r.id)).toEqual([id]);
  });

  it('lists the 120 seat states of a session for the catalog', async () => {
    const response = await app.inject({ url: `/internal/sessions/${SESSION}/seats` });
    const { seats } = response.json();
    expect(seats).toHaveLength(120);
    expect(seats[0]).toEqual({ id: 'A1', status: 'HELD' });
    expect((await app.inject({ url: `/internal/sessions/${randomUUID()}/seats` })).statusCode).toBe(404);
  });
});
