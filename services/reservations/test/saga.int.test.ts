import { randomUUID } from 'node:crypto';
import type { Pool } from '@cineseat/service-kit';
import type { TestDatabase } from '@cineseat/service-kit/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { Sweeper } from '../src/sweeper.js';
import { FakePayments, SESSION_3, createIdentity, setupDatabase } from './helpers.js';

let database: TestDatabase;
let pool: Pool;
let identity: Awaited<ReturnType<typeof createIdentity>>;
let payments: FakePayments;
let app: ReturnType<typeof buildApp>;
let seat = 0;

beforeAll(async () => {
  ({ database, pool } = await setupDatabase());
  identity = await createIdentity();
});

beforeEach(async () => {
  payments = new FakePayments();
  await app?.close();
  app = buildApp({ pool, keys: identity.keys, payments, logger: false });
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await database.drop();
});

/** Each test reserves fresh seats of session 3, so tests never collide. */
function nextSeat(): string {
  const row = 'ABCDEFGHIJ'[Math.floor(seat / 12)];
  seat += 1;
  return `${row}${((seat - 1) % 12) + 1}`;
}

async function hold(options: { target?: typeof app; userId?: string } = {}) {
  const token = await identity.tokenFor({ id: options.userId ?? randomUUID() });
  const seatId = nextSeat();
  const response = await (options.target ?? app).inject({
    method: 'POST',
    url: '/reservations',
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() },
    payload: { sessionId: SESSION_3, seatIds: [seatId] },
  });
  expect(response.statusCode).toBe(201);
  return { token, seatId, reservation: response.json() };
}

const pay = (token: string, id: string, target = app) =>
  target.inject({ method: 'POST', url: `/reservations/${id}/pay`, headers: { authorization: `Bearer ${token}` } });

async function state(id: string) {
  const { rows } = await pool.query(
    `SELECT r.status, r.release_reason, r.expires_at, array_agg(s.status ORDER BY s.seat_id) FILTER (WHERE s.seat_id IS NOT NULL) AS seats
     FROM reservations r LEFT JOIN session_seats s ON s.session_id = r.session_id AND s.seat_id = ANY(r.seat_ids)
     WHERE r.id = $1 GROUP BY r.id`,
    [id],
  );
  return rows[0];
}

async function events(id: string) {
  const { rows } = await pool.query("SELECT payload->>'type' AS type FROM outbox WHERE payload->>'reservationId' = $1 ORDER BY created_at", [id]);
  return rows.map((r) => r.type);
}

const sweeper = () => new Sweeper(pool, app.saga, payments, app.log, { intervalMs: 50, leaseSeconds: 10 });

describe('paying', () => {
  it('confirms an approved payment and sells the seats', async () => {
    const { token, reservation } = await hold();
    const response = await pay(token, reservation.id);

    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('CONFIRMED');
    expect(await state(reservation.id)).toMatchObject({ status: 'CONFIRMED', seats: ['SOLD'] });
    expect(await events(reservation.id)).toEqual(['seat.held', 'reservation.confirmed']);
  });

  it('charges once when the same payment is sent 50 times at once', async () => {
    const { token, reservation } = await hold();
    const responses = await Promise.all(Array.from({ length: 50 }, () => pay(token, reservation.id)));

    expect(payments.charges.filter((id) => id === reservation.id)).toHaveLength(1);
    expect(responses.every((r) => [200, 202].includes(r.statusCode))).toBe(true);
    expect((await state(reservation.id)).status).toBe('CONFIRMED');
  });

  it('releases the seats when the payment is declined (criterion 3)', async () => {
    payments.next = { outcome: 'declined' };
    const { token, reservation } = await hold();
    const response = await pay(token, reservation.id);

    expect(response.statusCode).toBe(402);
    expect(await state(reservation.id)).toMatchObject({ status: 'RELEASED', release_reason: 'payment_declined', seats: ['AVAILABLE'] });
    expect(await events(reservation.id)).toEqual(['seat.held', 'seat.released', 'reservation.cancelled']);
  });

  it('answers 503 without charging while the circuit is open, keeping the hold', async () => {
    payments.circuitOpen = true;
    const { token, reservation } = await hold();
    const response = await pay(token, reservation.id);

    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('15');
    expect(payments.charges).toHaveLength(0);
    expect(await state(reservation.id)).toMatchObject({ status: 'HELD', seats: ['HELD'] });
  });

  it('restores the original hold when the circuit opens during the call', async () => {
    payments.next = { outcome: 'circuit_open' };
    const { token, reservation } = await hold();
    const before = (await state(reservation.id)).expires_at.getTime();

    expect((await pay(token, reservation.id)).statusCode).toBe(503);
    const after = await state(reservation.id);
    expect(after.status).toBe('HELD');
    expect(after.expires_at.getTime()).toBe(before);
  });

  it('keeps the seats out of reach while a payment outcome is unknown', async () => {
    payments.next = { outcome: 'unknown', error: 'timeout' };
    const { token, reservation, seatId } = await hold();

    expect((await pay(token, reservation.id)).statusCode).toBe(202);
    expect(await state(reservation.id)).toMatchObject({ status: 'PAYMENT_PENDING', seats: ['HELD'] });
    const { rows } = await pool.query('SELECT hold_expires_at FROM session_seats WHERE session_id = $1 AND seat_id = $2', [SESSION_3, seatId]);
    expect(rows[0].hold_expires_at).toBeNull();
  });

  it("answers 404 for someone else's reservation and 409 for an expired one", async () => {
    const { reservation } = await hold();
    expect((await pay(await identity.tokenFor(), reservation.id)).statusCode).toBe(404);

    const shortHolds = buildApp({ pool, keys: identity.keys, payments, holdSeconds: 1, logger: false });
    const expired = await hold({ target: shortHolds });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const response = await pay(expired.token, expired.reservation.id);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('reservation_expired');
    await shortHolds.close();
  });
});

describe('recovery sweeper', () => {
  async function pendingPayment(chargeLanded: boolean) {
    // A grace period of zero makes the pending payment due for the sweeper at once.
    const quick = buildApp({ pool, keys: identity.keys, payments, paymentGraceSeconds: 0, logger: false });
    payments.next = { outcome: 'unknown', error: 'timeout' };
    const { token, reservation } = await hold({ target: quick });
    await pay(token, reservation.id, quick);
    if (chargeLanded) payments.statuses.set(reservation.id, 'APPROVED');
    await quick.close();
    return reservation.id as string;
  }

  it('confirms a pending payment that did go through', async () => {
    const id = await pendingPayment(true);
    await sweeper().sweep();
    expect((await state(id)).status).toBe('CONFIRMED');
  });

  it('voids and releases a pending payment that never arrived', async () => {
    const id = await pendingPayment(false);
    await sweeper().sweep();

    expect(payments.voided).toContain(id);
    expect(await state(id)).toMatchObject({ status: 'RELEASED', release_reason: 'payment_voided', seats: ['AVAILABLE'] });
  });

  it('retries later while the payment service is unreachable', async () => {
    const id = await pendingPayment(false);
    payments.lookupFails = true;
    await sweeper().sweep();

    const after = await state(id);
    expect(after.status).toBe('PAYMENT_PENDING');
    expect(after.expires_at.getTime()).toBeGreaterThan(Date.now() + 5000); // leased for another try
  });

  it('releases an abandoned hold soon after it expires (criterion 4)', async () => {
    const shortHolds = buildApp({ pool, keys: identity.keys, payments, holdSeconds: 1, logger: false });
    const { reservation } = await hold({ target: shortHolds });
    const running = new Sweeper(pool, shortHolds.saga, payments, shortHolds.log, { intervalMs: 100, leaseSeconds: 10 });
    running.start();
    await new Promise((resolve) => setTimeout(resolve, 1600));
    await running.stop();

    expect(await state(reservation.id)).toMatchObject({ status: 'RELEASED', release_reason: 'expired', seats: ['AVAILABLE'] });
    const metrics = await shortHolds.metrics.metrics();
    const sum = Number(/seat_release_delay_seconds_sum\{[^}]*\} ([\d.]+)/.exec(metrics)?.[1]);
    expect(sum).toBeGreaterThanOrEqual(0);
    expect(sum).toBeLessThan(1);
    await shortHolds.close();
  });
});

describe('admin status', () => {
  it('reports the circuit state and the events waiting in the outbox', async () => {
    payments.circuitOpen = true;
    const status = (await app.inject({ url: '/admin/status' })).json();
    expect(status.circuit).toBe('open');
    expect(status.outboxPending).toBeGreaterThan(0);
  });
});
