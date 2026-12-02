import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CreateReservationRequest, DomainEvent, RegisterRequest, parseOrReply } from '../src/index.js';

const sessionId = 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601';

describe('CreateReservationRequest', () => {
  it('accepts up to four distinct seats', () => {
    expect(CreateReservationRequest.safeParse({ sessionId, seatIds: ['A1', 'J12'] }).success).toBe(true);
  });

  it.each([
    [[], 'empty'],
    [['A1', 'A2', 'A3', 'A4', 'A5'], 'more than four'],
    [['A1', 'A1'], 'duplicated'],
    [['K1'], 'unknown row'],
    [['A13'], 'unknown number'],
  ])('rejects %j (%s)', (seatIds) => {
    expect(CreateReservationRequest.safeParse({ sessionId, seatIds }).success).toBe(false);
  });
});

describe('RegisterRequest', () => {
  it('requires a password of at least 8 characters', () => {
    const result = RegisterRequest.safeParse({ email: 'ana@example.com', name: 'Ana', password: 'short' });
    expect(result.success).toBe(false);
  });
});

describe('DomainEvent', () => {
  it('parses events by their type', () => {
    const event = DomainEvent.parse({
      type: 'seat.released',
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      sessionId,
      reservationId: randomUUID(),
      seatIds: ['B3'],
      reason: 'expired',
    });
    expect(event.type).toBe('seat.released');
  });

  it('rejects unknown event types', () => {
    expect(DomainEvent.safeParse({ type: 'seat.teleported' }).success).toBe(false);
  });
});

describe('parseOrReply', () => {
  it('answers 400 with the failing fields', () => {
    let status = 0;
    let body: unknown;
    const reply = { code: (s: number) => ((status = s), { send: (b: unknown) => (body = b) }) };

    expect(parseOrReply(RegisterRequest, { email: 'x' }, reply)).toBeUndefined();
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: 'invalid_request' });
  });
});
