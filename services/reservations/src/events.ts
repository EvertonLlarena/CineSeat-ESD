import { randomUUID } from 'node:crypto';
import { DomainEvent } from '@cineseat/contracts';
import { context, propagation } from '@opentelemetry/api';
import type { PoolClient } from '@cineseat/service-kit';

type EventFields<T extends DomainEvent['type']> = Omit<Extract<DomainEvent, { type: T }>, 'type' | 'eventId' | 'occurredAt'>;

/** Builds an event and checks it against the shared contract before it can be stored. */
export function newEvent<T extends DomainEvent['type']>(type: T, fields: EventFields<T>): DomainEvent {
  return DomainEvent.parse({ ...fields, type, eventId: randomUUID(), occurredAt: new Date().toISOString() });
}

/**
 * Stores an event in the outbox, inside the caller's transaction, with the current trace
 * context (none without tracing), so the relay can publish it in the same trace.
 */
export async function enqueue(client: PoolClient, event: DomainEvent): Promise<void> {
  const traceContext: Record<string, string> = {};
  propagation.inject(context.active(), traceContext);
  await client.query('INSERT INTO outbox (id, routing_key, payload, trace_context) VALUES ($1, $2, $3, $4)', [
    event.eventId,
    event.type,
    event,
    Object.keys(traceContext).length > 0 ? traceContext : null,
  ]);
}
