import { randomUUID } from 'node:crypto';
import { createPool, runMigrations, type Pool } from '@cineseat/service-kit';
import { createTestDatabase, type TestDatabase } from '@cineseat/service-kit/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

let database: TestDatabase;
let pool: Pool;
let app: FastifyInstance;

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  app = buildApp({ pool, logger: false });
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await database.drop();
});

const charge = (reservationId: string, amountCents = 3200) =>
  app.inject({ method: 'POST', url: '/payments', payload: { reservationId, amountCents } });
const voidPayment = (reservationId: string) => app.inject({ method: 'POST', url: `/payments/${reservationId}/void` });
const lookup = (reservationId: string) => app.inject({ url: `/payments/${reservationId}` });
const setFaults = (faults: object) => app.inject({ method: 'PUT', url: '/admin/faults', payload: faults });
const NONE = { declineRate: 0, errorRate: 0, latencyMs: 0 };

describe('charges', () => {
  it('approves once and replays the same decision for retries', async () => {
    const id = randomUUID();
    const first = await charge(id);
    expect(first.statusCode).toBe(201);
    expect(first.json().status).toBe('APPROVED');

    const retries = await Promise.all(Array.from({ length: 10 }, () => charge(id)));
    expect(retries.map((r) => r.json().status)).toEqual(Array(10).fill('APPROVED'));
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM payments WHERE reservation_id = $1', [id]);
    expect(rows[0].n).toBe(1);
  });

  it('records one decision even when the first charges race', async () => {
    await setFaults({ ...NONE, declineRate: 0.5 });
    const id = randomUUID();
    const results = await Promise.all(Array.from({ length: 20 }, () => charge(id)));
    expect(new Set(results.map((r) => r.json().status)).size).toBe(1);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    await setFaults(NONE);
  });

  it('answers 400 for an invalid request', async () => {
    expect((await app.inject({ method: 'POST', url: '/payments', payload: { reservationId: 'x' } })).statusCode).toBe(400);
  });
});

describe('voiding', () => {
  it('refunds an approved charge', async () => {
    const id = randomUUID();
    await charge(id);
    expect((await voidPayment(id)).json().status).toBe('REFUNDED');
    expect((await lookup(id)).json().status).toBe('REFUNDED');
  });

  it('leaves a tombstone that refuses a late charge', async () => {
    const id = randomUUID();
    expect((await lookup(id)).statusCode).toBe(404);
    expect((await voidPayment(id)).json().status).toBe('VOIDED');

    const late = await charge(id);
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ error: 'payment_voided', status: 'VOIDED' });
  });

  it('keeps a declined charge declined and is idempotent', async () => {
    await setFaults({ ...NONE, declineRate: 1 });
    const id = randomUUID();
    expect((await charge(id)).json().status).toBe('DECLINED');
    await setFaults(NONE);
    expect((await voidPayment(id)).json().status).toBe('DECLINED');
    expect((await voidPayment(id)).json().status).toBe('DECLINED');
  });
});

describe('fault injection', () => {
  it('fails with 500 at the configured error rate without recording a payment', async () => {
    await setFaults({ ...NONE, errorRate: 1 });
    const id = randomUUID();
    expect((await charge(id)).statusCode).toBe(500);
    expect((await lookup(id)).statusCode).toBe(404);
    await setFaults(NONE);
  });

  it('adds the configured latency', async () => {
    await setFaults({ ...NONE, latencyMs: 300 });
    const started = Date.now();
    await charge(randomUUID());
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    await setFaults(NONE);
  });

  it('rejects invalid fault settings', async () => {
    expect((await setFaults({ declineRate: 2, errorRate: 0, latencyMs: 0 })).statusCode).toBe(400);
  });
});
