import { AmqpClient, createPool, requireEnv, runMigrations, startService } from '@cineseat/service-kit';
import { buildApp } from './app.js';
import { NotificationConsumer } from './consumer.js';
import { smtpMailer } from './mailer.js';

const pool = createPool();
const retryDelaysMs = (process.env.RETRY_DELAYS_MS ?? '5000,30000,120000').split(',').map(Number);
let amqp: AmqpClient | undefined;

const app = buildApp({
  createConsumer(fastify) {
    amqp = new AmqpClient(requireEnv('RABBITMQ_URL'), fastify.log);
    const consumer = new NotificationConsumer(pool, amqp, smtpMailer(requireEnv('SMTP_URL')), fastify.log, retryDelaysMs, fastify.metrics);
    consumer.faults = { failureRate: Number(process.env.NOTIFY_FAILURE_RATE ?? 0) };
    return consumer;
  },
});

app.addHook('onClose', async () => {
  await amqp?.close();
  await pool.end();
});

await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
await startService(app, 3004);
app.consumer.start();
