import { createPool, requireEnv, runMigrations, startService } from '@cineseat/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { generateSigningKeys } from './keys.js';
import { ensureAdmin } from './users.js';

const pool = createPool();
const redis = process.env.REDIS_URL
  ? new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 2000, enableOfflineQueue: false })
  : undefined;

const app = await buildApp({
  pool,
  redis,
  keys: await generateSigningKeys(),
  catalogUrl: requireEnv('CATALOG_URL'),
  reservationsUrl: requireEnv('RESERVATIONS_URL'),
  reservationsCanaryUrl: process.env.RESERVATIONS_CANARY_URL || undefined,
  canaryWeight: Number(process.env.CANARY_WEIGHT ?? 0),
  paymentUrl: process.env.PAYMENT_URL,
  notificationsUrl: process.env.NOTIFICATIONS_URL,
  webRoot: process.env.WEB_ROOT ?? new URL('../../../apps/web/dist', import.meta.url).pathname,
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 300),
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000),
  accessTokenTtlSeconds: Number(process.env.ACCESS_TOKEN_TTL_SECONDS ?? 3600),
});

redis?.on('error', (error) => app.log.warn({ err: error }, 'redis unavailable'));
app.addHook('onClose', async () => {
  await pool.end();
  redis?.disconnect();
});

await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
await ensureAdmin(pool, process.env.ADMIN_EMAIL ?? 'admin@cineseat.local', requireEnv('ADMIN_PASSWORD'));
await startService(app, 3000);
