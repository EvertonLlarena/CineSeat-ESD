import { existsSync } from 'node:fs';
import { join } from 'node:path';
import httpProxy from '@fastify/http-proxy';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { LoginRequest, RegisterRequest, parseOrReply } from '@cineseat/contracts';
import { Counter, authenticate, createKeySource, createService, verifyAccessToken, type Pool } from '@cineseat/service-kit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { signAccessToken, type SigningKeys } from './keys.js';
import { EmailTakenError, authenticateUser, createUser } from './users.js';

export interface GatewayOptions {
  pool: Pool;
  keys: SigningKeys;
  catalogUrl: string;
  reservationsUrl: string;
  /** A second version of Reservations that receives canaryWeight percent of its traffic. */
  reservationsCanaryUrl?: string;
  canaryWeight?: number;
  paymentUrl?: string;
  notificationsUrl?: string;
  /** Folder with the built web app, served at the root. */
  webRoot?: string;
  redis?: Redis;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  accessTokenTtlSeconds?: number;
  logger?: boolean;
}

const UNLIMITED_PATHS = ['/health', '/metrics', '/.well-known/jwks.json'];
type Release = 'stable' | 'canary';
const isWeight = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100;
const STATIC_FILE = /^\/(assets\/|favicon|[^/]+\.(?:js|css|svg|png|ico|webmanifest)$)/;

export async function buildApp(options: GatewayOptions): Promise<FastifyInstance> {
  const app = createService({ name: 'gateway', logger: options.logger });
  const ttl = options.accessTokenTtlSeconds ?? 3600;
  const verifyKeys = createKeySource(options.keys.jwks);

  // Authenticated callers are limited per user, everyone else per IP. Only tokens this
  // gateway signed count, so a forged token cannot dodge the limit. If Redis is down the
  // limiter lets requests through (fail open, see ADR-005).
  await app.register(rateLimit, {
    global: true,
    max: options.rateLimitMax ?? 300,
    timeWindow: options.rateLimitWindowMs ?? 60_000,
    redis: options.redis,
    nameSpace: 'cineseat-rate-limit-',
    skipOnError: true,
    allowList: (request) => {
      const path = request.url.split('?')[0] ?? '';
      return UNLIMITED_PATHS.includes(path) || STATIC_FILE.test(path);
    },
    keyGenerator: async (request: FastifyRequest) => {
      const header = request.headers.authorization;
      if (header?.startsWith('Bearer ')) {
        try {
          const user = await verifyAccessToken(header.slice('Bearer '.length), verifyKeys);
          return `user:${user.id}`;
        } catch {
          // Fall through to the IP key.
        }
      }
      return `ip:${request.ip}`;
    },
  });

  app.get('/.well-known/jwks.json', async () => options.keys.jwks);

  app.post('/auth/register', async (request, reply) => {
    const body = parseOrReply(RegisterRequest, request.body, reply);
    if (!body) return reply;
    try {
      const user = await createUser(options.pool, body);
      return reply.code(201).send({ id: user.id, email: user.email, name: user.name });
    } catch (error) {
      if (error instanceof EmailTakenError) {
        return reply.code(409).send({ error: 'email_taken', message: 'This email is already registered' });
      }
      throw error;
    }
  });

  app.post('/auth/login', async (request, reply) => {
    const body = parseOrReply(LoginRequest, request.body, reply);
    if (!body) return reply;
    const user = await authenticateUser(options.pool, body.email, body.password);
    if (!user) return reply.code(401).send({ error: 'invalid_credentials' });
    return { accessToken: await signAccessToken(options.keys, user, ttl), tokenType: 'Bearer', expiresIn: ttl };
  });

  await app.register(httpProxy, { upstream: options.catalogUrl, prefix: '/api/catalog', rewritePrefix: '' });
  // Canary release of Reservations: each request goes to the canary with probability
  // weight/100, decided once per request. The weight changes at runtime through the admin
  // route below, so a bad canary is rolled back without a restart.
  const initialWeight = options.canaryWeight ?? 0;
  if (!isWeight(initialWeight)) throw new Error(`CANARY_WEIGHT must be an integer from 0 to 100, not ${initialWeight}`);
  const canary = { weight: options.reservationsCanaryUrl ? initialWeight : 0 };
  const releaseOf = new WeakMap<object, Release>();
  const responses = new Counter({
    name: 'gateway_reservations_responses_total',
    help: 'Responses from Reservations through the gateway, by release and status class',
    labelNames: ['release', 'code_class'],
    registers: [app.metrics],
  });
  app.addHook('onResponse', async (request, reply) => {
    const release = releaseOf.get(request);
    if (release) responses.inc({ release, code_class: `${Math.floor(reply.statusCode / 100)}xx` });
  });

  // No fixed upstream: with one, reply-from would pin every request to that origin.
  await app.register(httpProxy, {
    upstream: '',
    prefix: '/api/reservations',
    rewritePrefix: '/reservations',
    replyOptions: {
      getUpstream: (request) => {
        const release: Release = options.reservationsCanaryUrl && Math.random() * 100 < canary.weight ? 'canary' : 'stable';
        releaseOf.set(request, release);
        return release === 'canary' ? options.reservationsCanaryUrl! : options.reservationsUrl;
      },
    },
  });

  // Administrative routes for the demo panel. Only admins pass; the services behind them
  // are not published outside the Compose network.
  const adminOnly = authenticate(verifyKeys, { role: 'admin' });
  app.get('/api/admin/canary', { preHandler: adminOnly }, async () => ({ enabled: Boolean(options.reservationsCanaryUrl), ...canary }));
  app.put('/api/admin/canary', { preHandler: adminOnly }, async (request, reply) => {
    if (!options.reservationsCanaryUrl) return reply.code(409).send({ error: 'canary_disabled', message: 'RESERVATIONS_CANARY_URL is not set' });
    const weight = (request.body as { weight?: unknown } | undefined)?.weight;
    if (!isWeight(weight)) return reply.code(400).send({ error: 'invalid_weight', message: 'weight must be an integer from 0 to 100' });
    canary.weight = weight;
    request.log.info({ weight: canary.weight }, 'canary weight changed');
    return { enabled: true, ...canary };
  });
  const adminTargets = [
    ['/api/admin/payment', options.paymentUrl],
    ['/api/admin/notifications', options.notificationsUrl],
    ['/api/admin/reservations', options.reservationsUrl],
  ] as const;
  for (const [prefix, upstream] of adminTargets) {
    if (upstream) await app.register(httpProxy, { upstream, prefix, rewritePrefix: '/admin', preHandler: adminOnly });
  }

  if (options.webRoot && existsSync(join(options.webRoot, 'index.html'))) {
    await app.register(fastifyStatic, { root: options.webRoot, wildcard: false });
    // Client-side routes all load the app; unknown API paths stay JSON 404s.
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api/') && !request.url.startsWith('/auth/')) {
        return reply.type('text/html').sendFile('index.html');
      }
      return reply.code(404).send({ error: 'not_found' });
    });
  }

  return app;
}
