import { randomUUID } from 'node:crypto';
import { DomainEvent } from '@cineseat/contracts';
import type { PoolClient } from '@cineseat/service-kit';

type EventFields<T extends DomainEvent['type']> = Omit<Extract<DomainEvent, { type: T }>, 'type' | 'eventId' | 'occurredAt'>;

/** Builds an event and checks it against the shared contract before it can be stored. */
export function newEvent<T extends DomainEvent['type']>(type: T, fields: EventFields<T>): DomainEvent {
  return DomainEvent.parse({ ...fields, type, eventId: randomUUID(), occurredAt: new Date().toISOString() });
}

/** Stores an event in the outbox, inside the caller's transaction. */
export async function enqueue(client: PoolClient, event: DomainEvent): Promise<void> {
  await client.query('INSERT INTO outbox (id, routing_key, payload) VALUES ($1, $2, $3)', [event.eventId, event.type, event]);
}
