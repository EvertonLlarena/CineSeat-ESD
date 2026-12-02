import { ROOT_CONTEXT, context, propagation } from '@opentelemetry/api';
import type { FastifyBaseLogger } from 'fastify';
import { Counter, Gauge, withTransaction, type Pool, type Registry } from '@cineseat/service-kit';

export interface EventPublisher {
  publish(routingKey: string, payload: unknown, options: { messageId: string }): Promise<void>;
}

const BATCH_SIZE = 100;

/**
 * Publishes outbox rows to RabbitMQ and marks them only after the broker confirms
 * (ADR-004). Delivery is at least once: a crash between publish and mark repeats an
 * event, and consumers discard duplicates by event id.
 */
export class OutboxRelay {
  private timer?: NodeJS.Timeout;
  private running?: Promise<unknown>;
  private readonly published: Counter;

  constructor(
    private readonly pool: Pool,
    private readonly publisher: EventPublisher,
    private readonly log: FastifyBaseLogger,
    private readonly intervalMs: number,
    registry: Registry,
  ) {
    this.published = new Counter({ name: 'outbox_published_total', help: 'Events published from the outbox', registers: [registry] });
    new Gauge({
      name: 'outbox_pending',
      help: 'Events waiting in the outbox',
      registers: [registry],
      async collect() {
        const { rows } = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox WHERE published_at IS NULL');
        this.set(rows[0]!.n);
      },
    });
  }

  start(): void {
    const tick = () => {
      this.running = this.publishBatch()
        .then((count) => count)
        .catch((error: unknown) => {
          this.log.warn({ err: error }, 'outbox publish failed, retrying');
          return 0;
        })
        .then((count) => {
          if (this.timer) this.timer = setTimeout(tick, count === BATCH_SIZE ? 0 : this.intervalMs);
        });
    };
    this.timer = setTimeout(tick, this.intervalMs);
  }

  async stop(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  async publishBatch(): Promise<number> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<{ id: string; routing_key: string; payload: unknown; trace_context: Record<string, string> | null }>(
        `SELECT id, routing_key, payload, trace_context FROM outbox WHERE published_at IS NULL
         ORDER BY created_at LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED`,
      );
      for (const row of rows) {
        // Publish in the trace of the request that wrote the event, not in the relay's own.
        const parent = propagation.extract(ROOT_CONTEXT, row.trace_context ?? {});
        await context.with(parent, () => this.publisher.publish(row.routing_key, row.payload, { messageId: row.id }));
      }
      if (rows.length > 0) {
        await client.query('UPDATE outbox SET published_at = now() WHERE id = ANY($1)', [rows.map((r) => r.id)]);
        this.published.inc(rows.length);
      }
      return rows.length;
    });
  }
}
