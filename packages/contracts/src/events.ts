import { z } from 'zod';
import { SeatId } from './api.js';

/** Topic exchange that carries every domain event. */
export const EVENTS_EXCHANGE = 'cineseat.events';

const envelope = {
  eventId: z.uuid(),
  occurredAt: z.iso.datetime({ offset: true }),
};

const seatFields = {
  sessionId: z.uuid(),
  reservationId: z.uuid(),
  seatIds: z.array(SeatId).min(1),
};

export const SeatHeld = z.object({
  ...envelope,
  type: z.literal('seat.held'),
  ...seatFields,
  holdExpiresAt: z.iso.datetime({ offset: true }),
});

export const SeatReleased = z.object({
  ...envelope,
  type: z.literal('seat.released'),
  ...seatFields,
  reason: z.enum(['expired', 'payment_declined', 'payment_voided']),
});

const reservationFields = {
  ...seatFields,
  userId: z.uuid(),
  userEmail: z.email(),
  userName: z.string(),
};

export const ReservationConfirmed = z.object({
  ...envelope,
  type: z.literal('reservation.confirmed'),
  ...reservationFields,
  amountCents: z.number().int().nonnegative(),
});

export const ReservationCancelled = z.object({
  ...envelope,
  type: z.literal('reservation.cancelled'),
  ...reservationFields,
  reason: z.enum(['expired', 'payment_declined', 'payment_voided']),
});

export const DomainEvent = z.discriminatedUnion('type', [
  SeatHeld,
  SeatReleased,
  ReservationConfirmed,
  ReservationCancelled,
]);

export type SeatHeld = z.infer<typeof SeatHeld>;
export type SeatReleased = z.infer<typeof SeatReleased>;
export type ReservationConfirmed = z.infer<typeof ReservationConfirmed>;
export type ReservationCancelled = z.infer<typeof ReservationCancelled>;
export type DomainEvent = z.infer<typeof DomainEvent>;
export type DomainEventType = DomainEvent['type'];
