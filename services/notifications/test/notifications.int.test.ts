import { randomUUID } from 'node:crypto';
import { AmqpClient, EVENTS_EXCHANGE, createPool, runMigrations, type Pool } from '@cineseat/service-kit';
import { createTestDatabase, testInfra, type TestDatabase } from '@cineseat/service-kit/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { NotificationConsumer } from '../src/consumer.js';
import type { Mailer } from '../src/mailer.js';
import { DLQ, MAIN_QUEUE, retryQueue } from '../src/topology.js';

// Short delays keep the retry path fast in tests; production uses 5 s, 30 s and 2 min.
const DELAYS = [100, 200, 300];
let database: TestDatabase;
let pool: Pool;
let amqp: AmqpClient;
let app: ReturnType<typeof buildApp>;
const sent: { to: string; subject: string; text: string }[] = [];
let mailerDown = false;
const mailer: Mailer = {
  async send(message) {
    if (mailerDown) throw new Error('smtp unavailable');
    sent.push(message);
  },
};

beforeAll(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  app = buildApp({
    logger: false,
    createConsumer(fastify) {
      amqp = new AmqpClient(testInfra.rabbitmqUrl, fastify.log);
      return new NotificationConsumer(pool, amqp, mailer, fastify.log, DELAYS, fastify.metrics);
    },
  });
  // Start from empty queues: other runs may have left messages behind.
  await amqp.withChannel(async (channel) => {
    for (const queue of [MAIN_QUEUE, DLQ, ...DELAYS.map(retryQueue)]) await channel.deleteQueue(queue);
  });
  app.consumer.start();
  await new Promise((resolve) => setTimeout(resolve, 700));
});

afterEach(() => {
  mailerDown = false;
  app.consumer.faults = { failureRate: 0 };
});

afterAll(async () => {
  await app.close();
  await amqp.close();
  await pool.end();
  await database.drop();
});

function confirmedEvent(overrides: Record<string, unknown> = {}) {
  return {
    type: 'reservation.confirmed',
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    sessionId: 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601',
    reservationId: randomUUID(),
    seatIds: ['A1', 'A2'],
    userId: randomUUID(),
    userEmail: `${randomUUID()}@example.com`,
    userName: 'Ana',
    amountCents: 6400,
    ...overrides,
  };
}

const publish = (event: { type: string; eventId: string }) => amqp.publish(event.type, event, { messageId: event.eventId });
const mailsTo = (address: unknown) => sent.filter((m) => m.to === address);

describe('notifications', () => {
  it('sends one confirmation e-mail per event, even when it is delivered twice', async () => {
    const event = confirmedEvent();
    await publish(event);
    await publish(event);

    await expect.poll(() => mailsTo(event.userEmail).length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(mailsTo(event.userEmail)).toHaveLength(1);
    expect(mailsTo(event.userEmail)[0]!.subject).toBe('Reserva confirmada: assentos A1, A2');
    expect(mailsTo(event.userEmail)[0]!.text).toContain('R$');
  });

  it('explains why a reservation was cancelled', async () => {
    const event = confirmedEvent({ type: 'reservation.cancelled', reason: 'payment_declined', amountCents: undefined });
    await publish(event);
    await expect.poll(() => mailsTo(event.userEmail).length).toBe(1);
    expect(mailsTo(event.userEmail)[0]!.text).toContain('o pagamento foi recusado');
  });

  it('retries a temporary failure until the e-mail goes out', async () => {
    mailerDown = true;
    const event = confirmedEvent();
    await publish(event);
    await new Promise((resolve) => setTimeout(resolve, 150));
    mailerDown = false;

    await expect.poll(() => mailsTo(event.userEmail).length, { timeout: 5000 }).toBe(1);
  });

  it('dead-letters after three retries and replays without duplicating e-mails', async () => {
    app.consumer.faults = { failureRate: 1 };
    const event = confirmedEvent();
    await publish(event);

    await expect.poll(async () => (await app.consumer.status()).dlqDepth, { timeout: 5000 }).toBe(1);
    expect(mailsTo(event.userEmail)).toHaveLength(0);

    app.consumer.faults = { failureRate: 0 };
    const replay = await app.inject({ method: 'POST', url: '/admin/dlq/replay' });
    expect(replay.json()).toEqual({ replayed: 1 });
    await expect.poll(() => mailsTo(event.userEmail).length, { timeout: 5000 }).toBe(1);
    expect((await app.consumer.status()).dlqDepth).toBe(0);
  });

  it('sends malformed events straight to the dead-letter queue', async () => {
    await amqp.withChannel(async (channel) => {
      channel.publish(EVENTS_EXCHANGE, 'reservation.confirmed', Buffer.from('{not json'));
    });
    await expect.poll(async () => (await app.consumer.status()).dlqDepth, { timeout: 5000 }).toBe(1);
    await app.inject({ method: 'POST', url: '/admin/dlq/replay' }); // leaves it dead-lettered again
  });

  it('exposes its status and fault settings to the gateway', async () => {
    const status = await app.inject({ url: '/admin/status' });
    expect(status.json()).toMatchObject({ faults: { failureRate: 0 } });
    expect((await app.inject({ method: 'PUT', url: '/admin/faults', payload: { failureRate: 2 } })).statusCode).toBe(400);
  });
});
