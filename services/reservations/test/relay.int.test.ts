import { randomUUID } from 'node:crypto';
import { AmqpClient, EVENTS_EXCHANGE, Registry, type Pool } from '@cineseat/service-kit';
import { testInfra, type TestDatabase } from '@cineseat/service-kit/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { OutboxRelay } from '../src/relay.js';
import { FakePayments, SESSION, createIdentity, setupDatabase } from './helpers.js';

let database: TestDatabase;
let pool: Pool;
let app: ReturnType<typeof buildApp>;
let identity: Awaited<ReturnType<typeof createIdentity>>;
let amqp: AmqpClient;

beforeAll(async () => {
  ({ database, pool } = await setupDatabase());
  identity = await createIdentity();
  app = buildApp({ pool, keys: identity.keys, payments: new FakePayments(), logger: false });
  amqp = new AmqpClient(testInfra.rabbitmqUrl, app.log);
});

afterAll(async () => {
  await amqp.close();
  await app.close();
  await pool.end();
  await database.drop();
});

async function holdSeat(seatId: string) {
  const token = await identity.tokenFor();
  const response = await app.inject({
    method: 'POST',
    url: '/reservations',
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': randomUUID() },
    payload: { sessionId: SESSION, seatIds: [seatId] },
  });
  return response.json().id as string;
}

describe('OutboxRelay', () => {
  it('publishes pending events with their event id and marks them published', async () => {
    const queue = `relay-test-${randomUUID()}`;
    const received: { type: string; messageId: string }[] = [];
    // Publish only once the queue is bound: a fixed delay was sometimes too short when every
    // test file runs at the same time, and the event went to a queue that did not exist yet.
    let bound!: () => void;
    const queueBound = new Promise<void>((resolve) => (bound = resolve));
    amqp.consume(
      async (channel) => {
        await channel.assertQueue(queue, { exclusive: true });
        await channel.bindQueue(queue, EVENTS_EXCHANGE, 'seat.#');
        bound();
        return queue;
      },
      async (message, channel) => {
        received.push({ type: JSON.parse(message.content.toString()).type, messageId: message.properties.messageId });
        channel.ack(message);
      },
    );
    await queueBound;
    const reservationId = await holdSeat('H1');

    const relay = new OutboxRelay(pool, amqp, app.log, 50, app.metrics);
    expect(await relay.publishBatch()).toBe(1);

    await expect.poll(() => received.length, { timeout: 5000 }).toBe(1);
    const { rows } = await pool.query("SELECT id, published_at FROM outbox WHERE payload->>'reservationId' = $1", [reservationId]);
    expect(received[0]).toEqual({ type: 'seat.held', messageId: rows[0].id });
    expect(rows[0].published_at).not.toBeNull();
    expect(await relay.publishBatch()).toBe(0);
  });

  it('keeps events in the outbox while the broker is unavailable', async () => {
    await holdSeat('H2');
    const failing = { publish: async () => Promise.reject(new Error('broker down')) };
    const relay = new OutboxRelay(pool, failing, app.log, 50, new Registry());

    await expect(relay.publishBatch()).rejects.toThrow('broker down');
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM outbox WHERE published_at IS NULL');
    expect(rows[0].n).toBeGreaterThanOrEqual(1);
  });
});
