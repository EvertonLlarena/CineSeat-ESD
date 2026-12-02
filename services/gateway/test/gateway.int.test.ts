import { randomUUID } from 'node:crypto';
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

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  redis = new Redis(testInfra.redisUrl);
  keys = await generateSigningKeys();

  upstream = Fastify();
  upstream.get('/movies', async () => ({ from: 'catalog' }));
  upstream.get('/reservations/:id', async (request) => ({ from: 'reservations', params: request.params }));
  const upstreamUrl = await upstream.listen({ port: 0, host: '127.0.0.1' });

  app = await buildApp({
    pool,
    keys,
    redis,
    catalogUrl: upstreamUrl,
    reservationsUrl: upstreamUrl,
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
