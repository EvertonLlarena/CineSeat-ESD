import { AmqpClient, createKeySource, createPool, requireEnv, runMigrations, startService } from '@cineseat/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { PaymentClient } from './payment-client.js';
import { OutboxRelay } from './relay.js';
import { createSeatLock, parseStrategy } from './seat-locks.js';
import { seedSeats } from './seed.js';
import { Sweeper } from './sweeper.js';

const env = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

const pool = createPool();
// Redis is only needed by the "redis" seat-lock strategy of experiment E1.
const strategy = parseStrategy(process.env.SEAT_LOCK_STRATEGY);
const redis = strategy === 'redis' ? new Redis(requireEnv('REDIS_URL'), { maxRetriesPerRequest: 1, connectTimeout: 2000 }) : undefined;
const app = buildApp({
  seatLock: createSeatLock(strategy, redis, env('SEAT_LOCK_TTL_MS', 5000)),
  pool,
  keys: createKeySource(requireEnv('JWKS_URL')),
  payments: (registry) =>
    new PaymentClient({
      baseUrl: requireEnv('PAYMENT_URL'),
      timeoutMs: env('PAYMENT_TIMEOUT_MS', 2000),
      errorThresholdPercentage: env('BREAKER_ERROR_PERCENTAGE', 50),
      resetTimeoutMs: env('BREAKER_RESET_MS', 15_000),
      rollingWindowMs: env('BREAKER_WINDOW_MS', 10_000),
      volumeThreshold: env('BREAKER_VOLUME_THRESHOLD', 10),
      registry,
    }),
  holdSeconds: env('HOLD_SECONDS', 300),
  paymentGraceSeconds: env('PAYMENT_GRACE_SECONDS', 60),
});

const amqp = new AmqpClient(requireEnv('RABBITMQ_URL'), app.log);
const sweeper = new Sweeper(pool, app.saga, app.payments, app.log, {
  intervalMs: env('SWEEP_INTERVAL_MS', 1000),
  leaseSeconds: env('SETTLE_LEASE_SECONDS', 10),
});
const relay = new OutboxRelay(pool, amqp, app.log, env('OUTBOX_INTERVAL_MS', 200), app.metrics);

redis?.on('error', (error) => app.log.warn({ err: error }, 'redis unavailable'));
app.addHook('onClose', async () => {
  await Promise.all([sweeper.stop(), relay.stop()]);
  await amqp.close();
  redis?.disconnect();
  await pool.end();
});
app.log.info({ seatLockStrategy: strategy }, 'seat lock strategy');

await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
await seedSeats(pool);
await startService(app, 3002);
sweeper.start();
relay.start();
