import { MOVIES, SESSIONS } from '@cineseat/contracts';
import { AmqpClient, Registry, createPool, runMigrations, type Pool } from '@cineseat/service-kit';
import { createTestDatabase, testInfra, type TestDatabase } from '@cineseat/service-kit/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { SeatEvents } from '../src/live.js';
import { SeatMapService } from '../src/seat-map.js';
import { seedCatalog } from '../src/seed.js';

let database: TestDatabase;
let pool: Pool;
let app: FastifyInstance;
let amqp: AmqpClient;

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  await seedCatalog(pool);
  await seedCatalog(pool); // a second start must not duplicate anything
  app = buildApp({
    pool,
    logger: false,
    createSeatMap(fastify) {
      amqp = new AmqpClient(testInfra.rabbitmqUrl, fastify.log);
      const seatMap = new SeatMapService(pool, { fetch: async () => [] }, undefined, { enabled: false, ttlSeconds: 5 }, new Registry());
      return { seatMap, events: new SeatEvents(amqp, seatMap, fastify.log, new Registry()) };
    },
  });
});

afterAll(async () => {
  await app.close();
  await amqp.close();
  await pool.end();
  await database.drop();
});

describe('catalog', () => {
  it('lists every movie with its sessions', async () => {
    const { movies } = (await app.inject({ url: '/movies' })).json();
    expect(movies).toHaveLength(MOVIES.length);
    expect(movies.flatMap((m: { sessions: unknown[] }) => m.sessions)).toHaveLength(SESSIONS.length);
  });

  it('describes a session with its movie and a 10 by 12 layout', async () => {
    const session = SESSIONS[0]!;
    const response = await app.inject({ url: `/sessions/${session.id}` });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ id: session.id, room: session.room, priceCents: session.priceCents });
    expect(body.movie.id).toBe(session.movieId);
    expect(body.layout.rows).toHaveLength(10);
    expect(body.layout.rows.every((r: { seats: number }) => r.seats === 12)).toBe(true);
  });

  it.each(['00000000-0000-4000-8000-000000000000', 'not-a-uuid'])('answers 404 for session %s', async (id) => {
    expect((await app.inject({ url: `/sessions/${id}` })).statusCode).toBe(404);
  });
});
