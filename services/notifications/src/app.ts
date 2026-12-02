import { parseOrReply } from '@cineseat/contracts';
import { createService } from '@cineseat/service-kit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { NotificationConsumer } from './consumer.js';

const Faults = z.object({ failureRate: z.number().min(0).max(1) });

export interface NotificationOptions {
  /** Builds the consumer with the app's logger and metrics registry. */
  createConsumer(app: FastifyInstance): NotificationConsumer;
  logger?: boolean;
}

/** Health, metrics and the internal admin routes the gateway exposes to administrators. */
export function buildApp(options: NotificationOptions): FastifyInstance & { consumer: NotificationConsumer } {
  const app = createService({ name: 'notifications', logger: options.logger });
  const consumer = options.createConsumer(app);

  app.get('/admin/status', async () => ({ ...(await consumer.status()), faults: consumer.faults }));
  app.get('/admin/faults', async () => consumer.faults);
  app.put('/admin/faults', async (request, reply) => {
    const body = parseOrReply(Faults, request.body, reply);
    if (!body) return reply;
    consumer.faults = body;
    return body;
  });
  app.post('/admin/dlq/replay', async () => ({ replayed: await consumer.replayDeadLetters() }));

  return Object.assign(app, { consumer });
}
