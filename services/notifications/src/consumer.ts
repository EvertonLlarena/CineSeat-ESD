import { DomainEvent } from '@cineseat/contracts';
import { Counter, withTransaction, type AmqpClient, type Pool, type Registry } from '@cineseat/service-kit';
import type { Channel, ConsumeMessage } from 'amqplib';
import type { FastifyBaseLogger } from 'fastify';
import { composeEmail, type Mailer } from './mailer.js';
import { DLQ, MAIN_QUEUE, declareTopology, retryQueue } from './topology.js';

export interface NotificationFaults {
  failureRate: number;
}

const ATTEMPT_HEADER = 'x-attempt';

/**
 * Sends one e-mail per reservation event. The processed-events row and the e-mail share a
 * transaction, so a duplicate delivery is skipped. A failure goes to the next retry queue,
 * and after the last one to the dead-letter queue (ADR-006).
 */
export class NotificationConsumer {
  faults: NotificationFaults = { failureRate: 0 };
  private readonly results: Counter;

  constructor(
    private readonly pool: Pool,
    private readonly amqp: AmqpClient,
    private readonly mailer: Mailer,
    private readonly log: FastifyBaseLogger,
    private readonly retryDelaysMs: readonly number[],
    registry: Registry,
    private readonly random: () => number = Math.random,
  ) {
    this.results = new Counter({
      name: 'notifications_total',
      help: 'Reservation events handled, by result',
      labelNames: ['result'],
      registers: [registry],
    });
  }

  start(): void {
    this.amqp.consume(
      async (channel) => {
        await declareTopology(channel, this.retryDelaysMs);
        return MAIN_QUEUE;
      },
      (message, channel) => this.handle(message, channel),
    );
  }

  async handle(message: ConsumeMessage, channel: Channel): Promise<void> {
    const parsed = DomainEvent.safeParse(safeJson(message.content.toString()));
    if (!parsed.success || (parsed.data.type !== 'reservation.confirmed' && parsed.data.type !== 'reservation.cancelled')) {
      this.deadLetter(message, channel, 'invalid event');
      return;
    }
    const event = parsed.data;
    try {
      const sent = await withTransaction(this.pool, async (client) => {
        const { rowCount } = await client.query(
          `INSERT INTO processed_events (event_id, event_type, reservation_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [event.eventId, event.type, event.reservationId],
        );
        if (!rowCount) return false;
        if (this.random() < this.faults.failureRate) throw new Error('injected e-mail failure');
        await this.mailer.send(composeEmail(event));
        return true;
      });
      this.results.inc({ result: sent ? 'sent' : 'duplicate' });
      channel.ack(message);
    } catch (error) {
      this.retryOrDeadLetter(message, channel, error instanceof Error ? error.message : String(error));
    }
  }

  async status(): Promise<{ dlqDepth: number; retrying: number }> {
    return this.amqp.withChannel(async (channel) => {
      await declareTopology(channel, this.retryDelaysMs);
      const dlq = await channel.checkQueue(DLQ);
      let retrying = 0;
      for (const delay of this.retryDelaysMs) retrying += (await channel.checkQueue(retryQueue(delay))).messageCount;
      return { dlqDepth: dlq.messageCount, retrying };
    });
  }

  /** Moves every dead-lettered message back to the main queue with a fresh attempt count. */
  async replayDeadLetters(): Promise<number> {
    return this.amqp.withChannel(async (channel) => {
      await declareTopology(channel, this.retryDelaysMs);
      let replayed = 0;
      for (;;) {
        const message = await channel.get(DLQ, { noAck: false });
        if (!message) return replayed;
        channel.sendToQueue(MAIN_QUEUE, message.content, { ...message.properties, headers: { [ATTEMPT_HEADER]: 0 } });
        channel.ack(message);
        replayed += 1;
      }
    });
  }

  private retryOrDeadLetter(message: ConsumeMessage, channel: Channel, reason: string): void {
    const attempt = Number(message.properties.headers?.[ATTEMPT_HEADER] ?? 0);
    const delay = this.retryDelaysMs[attempt];
    if (delay === undefined) {
      this.deadLetter(message, channel, reason);
      return;
    }
    this.log.warn({ reason, attempt: attempt + 1, delayMs: delay }, 'notification failed, retrying later');
    channel.sendToQueue(retryQueue(delay), message.content, {
      ...message.properties,
      headers: { ...message.properties.headers, [ATTEMPT_HEADER]: attempt + 1, 'x-last-error': reason },
    });
    channel.ack(message);
    this.results.inc({ result: 'retried' });
  }

  private deadLetter(message: ConsumeMessage, channel: Channel, reason: string): void {
    this.log.error({ reason, messageId: message.properties.messageId }, 'notification dead-lettered');
    channel.sendToQueue(DLQ, message.content, {
      ...message.properties,
      headers: { ...message.properties.headers, 'x-last-error': reason },
    });
    channel.ack(message);
    this.results.inc({ result: 'dead_lettered' });
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
