import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, runMigrations, type Pool } from '@cineseat/service-kit';
import { createTestDatabase, type TestDatabase } from '@cineseat/service-kit/testing';
import { buildApp } from '../src/app.js';
import { generateSigningKeys, signAccessToken, type SigningKeys } from '../src/keys.js';

let database: TestDatabase;
let pool: Pool;
let keys: SigningKeys;
let stable: FastifyInstance;
let canary: FastifyInstance;
let urls: { stable: string; canary: string };
const apps: FastifyInstance[] = [];

// Two fake versions of Reservations that say who answered.
async function version(name: string) {
  const app = Fastify();
  app.get('/reservations', async () => ({ from: name }));
  app.get('/reservations/broken', async (_request, reply) => reply.code(500).send({ from: name }));
  return { app, url: await app.listen({ port: 0, host: '127.0.0.1' }) };
}

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  keys = await generateSigningKeys();
  const a = await version('stable');
  const b = await version('canary');
  ({ app: stable } = a);
  ({ app: canary } = b);
  urls = { stable: a.url, canary: b.url };
});

afterAll(async () => {
  await Promise.all([...apps, stable, canary].map((app) => app.close()));
  await pool.end();
  await database.drop();
});

async function gateway(options: { canaryUrl?: string; weight?: number } = {}) {
  const app = await buildApp({
    pool,
    keys,
    catalogUrl: urls.stable,
    reservationsUrl: urls.stable,
    reservationsCanaryUrl: options.canaryUrl,
    canaryWeight: options.weight,
    rateLimitMax: 100_000,
    logger: false,
  });
  apps.push(app);
  return app;
}

const token = (role: 'admin' | 'customer') =>
  signAccessToken(keys, { id: randomUUID(), email: `${role}@example.com`, name: role, role }, 60);

async function answers(app: FastifyInstance, times: number) {
  const responses = await Promise.all(Array.from({ length: times }, () => app.inject({ url: '/api/reservations' })));
  return responses.map((r) => r.json().from as string);
}

describe('canary release of Reservations', () => {
  it('sends everything to the stable version at weight 0 and everything to the canary at 100', async () => {
    const app = await gateway({ canaryUrl: urls.canary, weight: 0 });
    expect(new Set(await answers(app, 20))).toEqual(new Set(['stable']));

    const admin = await token('admin');
    const changed = await app.inject({ method: 'PUT', url: '/api/admin/canary', headers: { authorization: `Bearer ${admin}` }, payload: { weight: 100 } });
    expect(changed.json()).toEqual({ enabled: true, weight: 100 });
    expect(new Set(await answers(app, 20))).toEqual(new Set(['canary']));
  });

  it('splits traffic by weight and counts responses per release', async () => {
    const app = await gateway({ canaryUrl: urls.canary, weight: 30 });
    const from = await answers(app, 400);
    const share = from.filter((name) => name === 'canary').length / from.length;
    expect(share).toBeGreaterThan(0.2);
    expect(share).toBeLessThan(0.4);

    await app.inject({ url: '/api/reservations/broken' });
    const metrics = (await app.inject({ url: '/metrics' })).body;
    expect(metrics).toMatch(/gateway_reservations_responses_total\{release="canary",code_class="2xx",service="gateway"\} \d+/);
    expect(metrics).toMatch(/gateway_reservations_responses_total\{release="(stable|canary)",code_class="5xx",service="gateway"\} 1/);
  });

  it('lets only admins change the weight, within 0 to 100', async () => {
    const app = await gateway({ canaryUrl: urls.canary });
    const put = async (role: 'admin' | 'customer', weight: unknown) =>
      app.inject({ method: 'PUT', url: '/api/admin/canary', headers: { authorization: `Bearer ${await token(role)}` }, payload: { weight } });

    expect((await put('customer', 50)).statusCode).toBe(403);
    expect((await put('admin', 101)).statusCode).toBe(400);
    expect((await put('admin', 12.5)).statusCode).toBe(400);
    const read = await app.inject({ url: '/api/admin/canary', headers: { authorization: `Bearer ${await token('admin')}` } });
    expect(read.json()).toEqual({ enabled: true, weight: 0 });
  });

  it('keeps the canary off without RESERVATIONS_CANARY_URL', async () => {
    const app = await gateway({ weight: 50 });
    expect(new Set(await answers(app, 20))).toEqual(new Set(['stable']));
    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/canary',
      headers: { authorization: `Bearer ${await token('admin')}` },
      payload: { weight: 10 },
    });
    expect(put.statusCode).toBe(409);
  });

  it('refuses an invalid initial weight', async () => {
    await expect(gateway({ canaryUrl: urls.canary, weight: 150 })).rejects.toThrow(/CANARY_WEIGHT/);
  });
});
