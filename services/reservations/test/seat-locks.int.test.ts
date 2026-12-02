import { randomUUID } from 'node:crypto';
import type { Pool } from '@cineseat/service-kit';
import { testInfra, type TestDatabase } from '@cineseat/service-kit/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { SEAT_LOCK_STRATEGIES, createSeatLock, parseStrategy, redisLock, type SeatLockStrategy } from '../src/seat-locks.js';
import { FakePayments, SESSION, SESSION_2, SESSION_3, createIdentity, setupDatabase } from './helpers.js';

let database: TestDatabase;
let pool: Pool;
let replicaPool: Pool;
let redis: Redis;
let identity: Awaited<ReturnType<typeof createIdentity>>;
const apps: { close(): Promise<unknown> }[] = [];

beforeAll(async () => {
  ({ database, pool } = await setupDatabase());
  const { createPool } = await import('@cineseat/service-kit');
  replicaPool = createPool(database.url, 30);
  redis = new Redis(testInfra.redisUrl);
  identity = await createIdentity();
});

afterAll(async () => {
  await Promise.all(apps.map((app) => app.close()));
  await Promise.all([pool.end(), replicaPool.end()]);
  redis.disconnect();
  await database.drop();
});

// Two replicas with the same strategy, each with its own connection pool.
function replicas(strategy: SeatLockStrategy) {
  const lock = () => createSeatLock(strategy, redis);
  const made = [pool, replicaPool].map((p) => buildApp({ pool: p, keys: identity.keys, payments: new FakePayments(), seatLock: lock(), logger: false }));
  apps.push(...made);
  return made;
}

// Each strategy works on its own session, so the cases never share seats.
const SESSIONS: Record<SeatLockStrategy, string> = { conditional: SESSION, for_update: SESSION_2, redis: SESSION_3 };

async function reserve(app: ReturnType<typeof buildApp>, sessionId: string, seatIds: string[]) {
  return app.inject({
    method: 'POST',
    url: '/reservations',
    headers: { authorization: `Bearer ${await identity.tokenFor()}`, 'idempotency-key': randomUUID() },
    payload: { sessionId, seatIds },
  });
}

describe.each(SEAT_LOCK_STRATEGIES)('seat lock strategy %s (experiment E1)', (strategy) => {
  const sessionId = SESSIONS[strategy];

  it('lets exactly one of 100 concurrent attempts across two replicas hold a seat', async () => {
    const [a, b] = replicas(strategy);
    const responses = await Promise.all(Array.from({ length: 100 }, (_, i) => reserve(i % 2 ? b! : a!, sessionId, ['E5'])));

    const unexpected = responses.filter((r) => ![201, 409].includes(r.statusCode)).map((r) => `${r.statusCode} ${r.body}`);
    expect(unexpected).toEqual([]);
    expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(1);
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM reservations WHERE status = 'HELD' AND session_id = $1 AND 'E5' = ANY(seat_ids)",
      [sessionId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('holds all requested seats or none, without deadlocks in opposite order', async () => {
    const [a, b] = replicas(strategy);
    const responses = await Promise.all(
      Array.from({ length: 40 }, (_, i) => reserve(i % 2 ? b! : a!, sessionId, i % 4 < 2 ? ['C1', 'C2'] : ['C2', 'C1'])),
    );

    expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.statusCode === 409)).toHaveLength(39);
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM session_seats WHERE session_id = $1 AND seat_id IN ('C1', 'C2') AND status = 'HELD'",
      [sessionId],
    );
    expect(rows[0].n).toBe(2);
  });

  it('reports which strategy is active', async () => {
    const [a] = replicas(strategy);
    expect((await a!.inject({ url: '/admin/status' })).json()).toMatchObject({ seatLockStrategy: strategy });
  });
});

describe('redis seat lock', () => {
  it('releases its locks after the transaction, even when it fails', async () => {
    const lock = redisLock(redis);
    await expect(lock.around(SESSION_3, ['J1', 'J2'], async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await redis.exists(`seat-lock:${SESSION_3}:J1`, `seat-lock:${SESSION_3}:J2`)).toBe(0);
  });

  it('answers a seat locked by someone else as unavailable and frees what it took', async () => {
    await redis.set(`seat-lock:${SESSION_3}:J4`, 'someone-else', 'PX', 5000);
    const lock = redisLock(redis);
    await expect(lock.around(SESSION_3, ['J3', 'J4'], async () => 'never')).rejects.toMatchObject({ seatId: 'J4' });
    expect(await redis.exists(`seat-lock:${SESSION_3}:J3`)).toBe(0);
    expect(await redis.get(`seat-lock:${SESSION_3}:J4`)).toBe('someone-else');
  });
});

describe('configuration', () => {
  it('accepts the three strategies and rejects anything else', () => {
    expect(parseStrategy(undefined)).toBe('conditional');
    expect(parseStrategy('for_update')).toBe('for_update');
    expect(() => parseStrategy('optimistic')).toThrow(/SEAT_LOCK_STRATEGY/);
    expect(() => createSeatLock('redis')).toThrow(/REDIS_URL/);
  });
});
