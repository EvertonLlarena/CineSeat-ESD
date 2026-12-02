import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { AmqpClient, EVENTS_EXCHANGE, createService } from '../src/index.js';
import { testInfra } from '../src/testing.js';

const log = createService({ name: 'amqp-test', logger: false }).log;
const clients: AmqpClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
});

describe('AmqpClient', () => {
  it('delivers a confirmed publish to a bound consumer', async () => {
    const client = new AmqpClient(testInfra.rabbitmqUrl, log);
    clients.push(client);
    const routingKey = `test.${randomUUID()}`;
    const received = new Promise<unknown>((resolve) => {
      client.consume(
        async (channel) => {
          const { queue } = await channel.assertQueue('', { exclusive: true });
          await channel.bindQueue(queue, EVENTS_EXCHANGE, routingKey);
          return queue;
        },
        async (message, channel) => {
          channel.ack(message);
          resolve(JSON.parse(message.content.toString()));
        },
      );
    });
    // Give the consumer time to bind its queue before publishing.
    await new Promise((resolve) => setTimeout(resolve, 500));

    await client.publish(routingKey, { hello: 'world' }, { messageId: randomUUID() });

    await expect(received).resolves.toEqual({ hello: 'world' });
  });
});
