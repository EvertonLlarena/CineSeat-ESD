import { randomUUID } from 'node:crypto';
import { SESSIONS } from '@cineseat/contracts';
import { AmqpClient, Registry, createPool, runMigrations, type Pool } from '@cineseat/service-kit';
import { createTestDatabase, testInfra, type TestDatabase } from '@cineseat/service-kit/testing';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { SeatEvents, type SeatChange } from '../src/live.js';
import { SeatMapService, type SeatState } from '../src/seat-map.js';
import { seedCatalog } from '../src/seed.js';

const SESSION = SESSIONS[0]!.id;
let database: TestDatabase;
let pool: Pool;
let redis: Redis;
let amqp: AmqpClient;
let app: ReturnType<typeof buildApp>;
let states: SeatState[];
let fetches = 0;
let sourceDown = false;
let fetchDelayMs = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  await seedCatalog(pool);
  redis = new Redis(testInfra.redisUrl);
  app = buildApp({
    pool,
    logger: false,
    keepAliveMs: 100,
    createSeatMap(fastify) {
      amqp = new AmqpClient(testInfra.rabbitmqUrl, fastify.log);
      const source = {
        async fetch() {
          fetches += 1;
          if (fetchDelayMs) await new Promise((resolve) => setTimeout(resolve, fetchDelayMs));
          if (sourceDown) throw new Error('reservations unavailable');
          return states;
        },
      };
      const seatMap = new SeatMapService(pool, source, redis, { enabled: true, ttlSeconds: 60 }, fastify.metrics);
      return { seatMap, events: new SeatEvents(amqp, seatMap, fastify.log, fastify.metrics) };
    },
  });
  app.events.start();
  await new Promise((resolve) => setTimeout(resolve, 600));
});

beforeEach(async () => {
  states = [{ id: 'A1', status: 'HELD' }, { id: 'A2', status: 'SOLD' }];
  fetches = 0;
  sourceDown = false;
  fetchDelayMs = 0;
  await redis.del(`seatmap:${SESSION}`);
});

afterAll(async () => {
  await app.close();
  await amqp.close();
  redis.disconnect();
  await pool.end();
  await database.drop();
});

const getMap = () => app.inject({ url: `/sessions/${SESSION}/seat-map` });

describe('seat map', () => {
  it('composes the layout with the seat states', async () => {
    const response = await getMap();
    expect(response.statusCode).toBe(200);
    const map = response.json();
    expect(map.rows).toHaveLength(10);
    expect(map.rows[0].seats.slice(0, 3)).toEqual([
      { id: 'A1', number: 1, status: 'HELD' },
      { id: 'A2', number: 2, status: 'SOLD' },
      { id: 'A3', number: 3, status: 'SOLD' }, // unknown to Reservations, so never offered
    ]);
  });

  it('serves repeated reads from Redis (Cache-Aside)', async () => {
    expect((await getMap()).headers['x-cache']).toBe('miss');
    expect((await getMap()).headers['x-cache']).toBe('hit');
    expect(fetches).toBe(1);
  });

  it('rebuilds once for many concurrent misses', async () => {
    fetchDelayMs = 100;
    await Promise.all(Array.from({ length: 25 }, () => getMap()));
    expect(fetches).toBe(1);
  });

  it('answers 503 when seat states are unavailable and nothing is cached', async () => {
    sourceDown = true;
    expect((await getMap()).statusCode).toBe(503);
  });

  it('answers 404 for an unknown session', async () => {
    expect((await app.inject({ url: `/sessions/${randomUUID()}/seat-map` })).statusCode).toBe(404);
  });
});

describe('live updates', () => {
  it('invalidates the cache and notifies subscribers when a seat event arrives', async () => {
    await getMap();
    expect((await getMap()).headers['x-cache']).toBe('hit');
    const changes: SeatChange[] = [];
    const unsubscribe = app.events.subscribe(SESSION, (change) => changes.push(change));

    await amqp.publish('seat.released', {
      type: 'seat.released',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      sessionId: SESSION,
      reservationId: randomUUID(),
      seatIds: ['A1'],
      reason: 'expired',
    }, { messageId: randomUUID() });

    await expect.poll(() => changes.length, { timeout: 5000 }).toBe(1);
    expect(changes[0]).toEqual({ sessionId: SESSION, seatIds: ['A1'], status: 'AVAILABLE' });
    expect((await getMap()).headers['x-cache']).toBe('miss');
    unsubscribe();
  });

  it('streams seat changes to the browser as Server-Sent Events', async () => {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const controller = new AbortController();
    const response = await fetch(`${address}/sessions/${SESSION}/events`, { signal: controller.signal });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const reader = response.body!.getReader();
    let received = '';
    const readUntil = async (needle: string) => {
      while (!received.includes(needle)) received += new TextDecoder().decode((await reader.read()).value);
    };
    await readUntil('retry: 3000');

    await app.events.apply(
      JSON.stringify({
        type: 'seat.held',
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        sessionId: SESSION,
        reservationId: randomUUID(),
        seatIds: ['B4', 'B5'],
        holdExpiresAt: new Date().toISOString(),
      }),
    );
    await readUntil('event: seats');
    await readUntil('\n\n');
    expect(received).toContain(`data: {"sessionId":"${SESSION}","seatIds":["B4","B5"],"status":"HELD"}`);
    await readUntil(': keep-alive');
    controller.abort();
  });
});

describe('without the cache', () => {
  it('reads from Reservations every time when caching is disabled (experiment E2)', async () => {
    const seatMap = new SeatMapService(pool, { fetch: async () => { fetches += 1; return states; } }, redis, { enabled: false, ttlSeconds: 60 }, new Registry());
    await seatMap.get(SESSION);
    const second = await seatMap.get(SESSION);
    expect(second?.cache).toBe('disabled');
    expect(fetches).toBe(2);
  });
});
