import { DomainEvent } from '@cineseat/contracts';
import { EVENTS_EXCHANGE, Gauge, type AmqpClient, type Registry } from '@cineseat/service-kit';
import type { FastifyBaseLogger } from 'fastify';
import type { SeatMapService, SeatStatus } from './seat-map.js';

export interface SeatChange {
  sessionId: string;
  seatIds: string[];
  status: SeatStatus;
}

const STATUS_BY_EVENT: Partial<Record<DomainEvent['type'], SeatStatus>> = {
  'seat.held': 'HELD',
  'seat.released': 'AVAILABLE',
  'reservation.confirmed': 'SOLD',
};

/**
 * Each Catalog instance binds its own exclusive queue (Messaging Fanout), so every
 * instance invalidates its cache and pushes the change to the browsers it serves (ADR-007).
 */
export class SeatEvents {
  private readonly subscribers = new Map<string, Set<(change: SeatChange) => void>>();

  constructor(
    private readonly amqp: AmqpClient,
    private readonly seatMap: SeatMapService,
    private readonly log: FastifyBaseLogger,
    registry: Registry,
  ) {
    const subscribers = this.subscribers;
    new Gauge({
      name: 'sse_clients',
      help: 'Browsers connected to the live seat map',
      registers: [registry],
      collect() {
        let total = 0;
        for (const set of subscribers.values()) total += set.size;
        this.set(total);
      },
    });
  }

  start(): void {
    this.amqp.consume(
      async (channel) => {
        const { queue } = await channel.assertQueue('', { exclusive: true, autoDelete: true });
        for (const key of Object.keys(STATUS_BY_EVENT)) await channel.bindQueue(queue, EVENTS_EXCHANGE, key);
        return queue;
      },
      async (message, channel) => {
        await this.apply(message.content.toString());
        channel.ack(message);
      },
    );
  }

  async apply(raw: string): Promise<void> {
    let parsed: ReturnType<typeof DomainEvent.safeParse>;
    try {
      parsed = DomainEvent.safeParse(JSON.parse(raw));
    } catch {
      this.log.warn('ignoring a malformed seat event');
      return;
    }
    if (!parsed.success) return;
    const status = STATUS_BY_EVENT[parsed.data.type];
    if (!status || !('seatIds' in parsed.data)) return;
    const change: SeatChange = { sessionId: parsed.data.sessionId, seatIds: parsed.data.seatIds, status };
    await this.seatMap.invalidate(change.sessionId);
    for (const notify of this.subscribers.get(change.sessionId) ?? []) notify(change);
  }

  subscribe(sessionId: string, notify: (change: SeatChange) => void): () => void {
    const set = this.subscribers.get(sessionId) ?? new Set();
    set.add(notify);
    this.subscribers.set(sessionId, set);
    return () => {
      set.delete(notify);
      if (set.size === 0) this.subscribers.delete(sessionId);
    };
  }
}
