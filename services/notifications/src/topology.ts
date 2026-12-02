import { EVENTS_EXCHANGE } from '@cineseat/service-kit';
import type { Channel } from 'amqplib';

export const MAIN_QUEUE = 'notifications.reservation-events';
export const DLQ = 'notifications.dlq';
export const ROUTING_KEYS = ['reservation.confirmed', 'reservation.cancelled'];

/** Retry delays, one queue each. A queue's name carries its delay, so changing a delay never clashes with an existing queue. */
export const retryQueue = (delayMs: number) => `notifications.retry.${delayMs}ms`;

/**
 * Main queue bound to the reservation events, one delay queue per retry whose messages
 * dead-letter back to the main queue when their TTL ends, and a dead-letter queue (ADR-006).
 */
export async function declareTopology(channel: Channel, retryDelaysMs: readonly number[]): Promise<void> {
  await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
  await channel.assertQueue(MAIN_QUEUE, { durable: true });
  for (const key of ROUTING_KEYS) await channel.bindQueue(MAIN_QUEUE, EVENTS_EXCHANGE, key);
  for (const delay of retryDelaysMs) {
    await channel.assertQueue(retryQueue(delay), {
      durable: true,
      arguments: { 'x-message-ttl': delay, 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': MAIN_QUEUE },
    });
  }
  await channel.assertQueue(DLQ, { durable: true });
}
