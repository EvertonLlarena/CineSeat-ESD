import { AmqpClient, createPool, requireEnv, runMigrations, startService } from '@cineseat/service-kit';
import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { SeatEvents } from './live.js';
import { SeatMapService, httpSeatStates } from './seat-map.js';
import { seedCatalog } from './seed.js';

const pool = createPool();
const redis = process.env.REDIS_URL
  ? new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 2000, enableOfflineQueue: false })
  : undefined;
let amqp: AmqpClient | undefined;

const app = buildApp({
  pool,
  createSeatMap(fastify) {
    amqp = new AmqpClient(requireEnv('RABBITMQ_URL'), fastify.log);
    const seatMap = new SeatMapService(
      pool,
      httpSeatStates(requireEnv('RESERVATIONS_URL')),
      redis,
      { enabled: process.env.CACHE_ENABLED !== 'false', ttlSeconds: Number(process.env.SEATMAP_TTL_SECONDS ?? 5) },
      fastify.metrics,
    );
    return { seatMap, events: new SeatEvents(amqp, seatMap, fastify.log, fastify.metrics) };
  },
});

redis?.on('error', (error) => app.log.warn({ err: error }, 'redis unavailable'));
app.addHook('onClose', async () => {
  await amqp?.close();
  redis?.disconnect();
  await pool.end();
});

await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
await seedCatalog(pool);
await startService(app, 3001);
app.events.start();
