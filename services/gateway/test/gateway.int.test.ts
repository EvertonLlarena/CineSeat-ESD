import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKeySource, createPool, runMigrations, verifyAccessToken, type Pool } from '@cineseat/service-kit';
import { createTestDatabase, testInfra, type TestDatabase } from '@cineseat/service-kit/testing';
import { buildApp } from '../src/app.js';
import { generateSigningKeys, type SigningKeys } from '../src/keys.js';
import { ensureAdmin } from '../src/users.js';

let database: TestDatabase;
let pool: Pool;
let redis: Redis;
let keys: SigningKeys;
let upstream: FastifyInstance;
let app: FastifyInstance;
let webRoot: string;

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  redis = new Redis(testInfra.redisUrl);
  keys = await generateSigningKeys();

  upstream = Fastify();
  upstream.get('/movies', async () => ({ from: 'catalog' }));
  upstream.get('/reservations/:id', async (request) => ({ from: 'reservations', params: request.params }));
  upstream.get('/admin/faults', async () => ({ from: 'admin' }));
  const upstreamUrl = await upstream.listen({ port: 0, host: '127.0.0.1' });
  webRoot = await mkdtemp(join(tmpdir(), 'web-'));
  await mkdir(join(webRoot, 'assets'));
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>CineSeat</title>');
  await writeFile(join(webRoot, 'assets', 'app.js'), 'console.log(1)');

  app = await buildApp({
    pool,
    keys,
    redis,
    catalogUrl: upstreamUrl,
    reservationsUrl: upstreamUrl,
    paymentUrl: upstreamUrl,
    webRoot,
    rateLimitMax: 5,
    rateLimitWindowMs: 60_000,
    logger: false,
  });
});

afterAll(async () => {
  await app.close();
  await upstream.close();
  redis.disconnect();
  await pool.end();
  await database.drop();
});

const email = () => `user-${randomUUID()}@example.com`;
const register = (body: object) => app.inject({ method: 'POST', url: '/auth/register', payload: body, remoteAddress: randomIp() });
const login = (body: object) => app.inject({ method: 'POST', url: '/auth/login', payload: body, remoteAddress: randomIp() });
const randomIp = () => `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

describe('authentication', () => {
  it('registers a user and issues a token the services can verify', async () => {
    const address = email();
    expect((await register({ email: address, name: 'Ana', password: 'cinema123' })).statusCode).toBe(201);

    const response = await login({ email: address.toUpperCase(), password: 'cinema123' });

    expect(response.statusCode).toBe(200);
    const { accessToken } = response.json();
    const jwks = (await app.inject({ url: '/.well-known/jwks.json' })).json();
    const user = await verifyAccessToken(accessToken, createKeySource(jwks));
    expect(user).toMatchObject({ email: address, name: 'Ana', role: 'customer' });
  });

  it('refuses a duplicated email regardless of case', async () => {
    const address = email();
    await register({ email: address, name: 'Ana', password: 'cinema123' });
    const response = await register({ email: address.toUpperCase(), name: 'Bia', password: 'cinema123' });
    expect(response.statusCode).toBe(409);
  });

  it.each([
    ['wrong password', 'cinema999'],
    ['unknown user', null],
  ])('answers 401 for a %s', async (_label, password) => {
    const address = email();
    await register({ email: address, name: 'Ana', password: 'cinema123' });
    const response = await login({ email: password ? address : email(), password: password ?? 'cinema123' });
    expect(response.statusCode).toBe(401);
  });

  it('answers 400 for invalid input', async () => {
    expect((await register({ email: 'not-an-email', name: '', password: 'x' })).statusCode).toBe(400);
  });

  it('creates the administrator once', async () => {
    await ensureAdmin(pool, 'admin@test.local', 'admin-pass');
    await ensureAdmin(pool, 'admin@test.local', 'other-pass');
    const response = await login({ email: 'admin@test.local', password: 'admin-pass' });
    const user = await verifyAccessToken(response.json().accessToken, createKeySource(keys.jwks));
    expect(user.role).toBe('admin');
  });
});

describe('routing', () => {
  it('forwards catalog and reservation routes to their services', async () => {
    const catalog = await app.inject({ url: '/api/catalog/movies', remoteAddress: randomIp() });
    expect(catalog.json()).toEqual({ from: 'catalog' });

    const reservation = await app.inject({ url: '/api/reservations/abc', remoteAddress: randomIp() });
    expect(reservation.json()).toEqual({ from: 'reservations', params: { id: 'abc' } });
  });
});

describe('rate limiting', () => {
  it('answers 429 after the limit, counted per client in Redis', async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      statuses.push((await app.inject({ url: '/api/catalog/movies', remoteAddress: ip })).statusCode);
    }
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses.slice(5)).toEqual([429, 429]);

    const otherClient = await app.inject({ url: '/api/catalog/movies', remoteAddress: randomIp() });
    expect(otherClient.statusCode).toBe(200);
  });

  it('never limits health checks', async () => {
    const ip = randomIp();
    for (let i = 0; i < 8; i += 1) {
      expect((await app.inject({ url: '/health', remoteAddress: ip })).statusCode).toBe(200);
    }
  });
});

describe('admin routes', () => {
  async function tokenFor(role: 'admin' | 'customer') {
    const address = role === 'admin' ? 'admin@routes.local' : email();
    if (role === 'admin') await ensureAdmin(pool, address, 'admin-pass');
    else await register({ email: address, name: 'Ana', password: 'cinema123' });
    return (await login({ email: address, password: role === 'admin' ? 'admin-pass' : 'cinema123' })).json().accessToken as string;
  }
  const admin = (token?: string) =>
    app.inject({ url: '/api/admin/payment/faults', remoteAddress: randomIp(), headers: token ? { authorization: `Bearer ${token}` } : {} });

  it('lets administrators through', async () => {
    const response = await admin(await tokenFor('admin'));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ from: 'admin' });
  });

  it('refuses customers with 403 and anonymous callers with 401', async () => {
    expect((await admin(await tokenFor('customer'))).statusCode).toBe(403);
    expect((await admin()).statusCode).toBe(401);
  });
});

describe('web app', () => {
  it('serves the app, its assets and client-side routes', async () => {
    const home = await app.inject({ url: '/', remoteAddress: randomIp() });
    expect(home.statusCode).toBe(200);
    expect(home.body).toContain('<title>CineSeat</title>');
    expect((await app.inject({ url: '/assets/app.js', remoteAddress: randomIp() })).statusCode).toBe(200);
    expect((await app.inject({ url: '/sessions/abc', remoteAddress: randomIp() })).body).toContain('CineSeat');
  });

  it('keeps unknown API paths as JSON 404s', async () => {
    const response = await app.inject({ url: '/api/unknown', remoteAddress: randomIp() });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'not_found' });
  });
});
