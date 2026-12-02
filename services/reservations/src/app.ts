import { CreateReservationRequest, parseOrReply } from '@cineseat/contracts';
import { authenticate, createService, type KeySource, type Pool, type Registry } from '@cineseat/service-kit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createMetrics } from './metrics.js';
import type { PaymentPort } from './payment-client.js';
import { Reservations, toView } from './reservations.js';
import { PurchaseSaga } from './saga.js';
import { conditionalLock, type SeatLock } from './seat-locks.js';

export interface ReservationOptions {
  pool: Pool;
  keys: KeySource;
  /** A payment port, or a factory that receives the app's metrics registry. */
  payments: PaymentPort | ((registry: Registry) => PaymentPort);
  holdSeconds?: number;
  paymentGraceSeconds?: number;
  /** How seat contention is decided (experiment E1); the conditional update by default. */
  seatLock?: SeatLock;
  logger?: boolean;
}

const IdParams = z.object({ id: z.uuid() });
const IdempotencyKey = z.string().min(1).max(128);

export function buildApp(options: ReservationOptions): FastifyInstance & { saga: PurchaseSaga; payments: PaymentPort } {
  const app = createService({ name: 'reservations', logger: options.logger });
  const metrics = createMetrics(app.metrics);
  const seatLock = options.seatLock ?? conditionalLock;
  const reservations = new Reservations(options.pool, metrics, options.holdSeconds ?? 300, seatLock);
  const payments = typeof options.payments === 'function' ? options.payments(app.metrics) : options.payments;
  const saga = new PurchaseSaga(options.pool, payments, metrics, options.paymentGraceSeconds ?? 60);
  const auth = authenticate(options.keys);

  app.post('/reservations', { preHandler: auth }, async (request, reply) => {
    const key = IdempotencyKey.safeParse(request.headers['idempotency-key']);
    if (!key.success) {
      return reply.code(400).send({ error: 'missing_idempotency_key', message: 'Send an Idempotency-Key header' });
    }
    const body = parseOrReply(CreateReservationRequest, request.body, reply);
    if (!body) return reply;

    const result = await reservations.create(request.user!, body, key.data);
    switch (result.kind) {
      case 'created':
        return reply.code(201).send(toView(result.reservation));
      case 'existing':
        return reply.code(200).send(toView(result.reservation));
      case 'conflict':
        return reply.code(409).send({ error: 'seat_unavailable', seatId: result.seatId });
      case 'key_reused':
        return reply.code(422).send({ error: 'idempotency_key_reused', message: 'This key was used for a different request' });
      case 'session_not_found':
        return reply.code(404).send({ error: 'session_not_found' });
    }
  });

  app.get('/reservations', { preHandler: auth }, async (request) => ({
    reservations: (await reservations.listForUser(request.user!.id)).map(toView),
  }));

  app.get('/reservations/:id', { preHandler: auth }, async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    const reservation = params.success ? await reservations.get(params.data.id) : undefined;
    // Someone else's reservation looks the same as a missing one.
    if (!reservation || (reservation.user_id !== request.user!.id && request.user!.role !== 'admin')) {
      return reply.code(404).send({ error: 'reservation_not_found' });
    }
    return toView(reservation);
  });

  app.post('/reservations/:id/pay', { preHandler: auth }, async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'reservation_not_found' });

    const result = await saga.pay(request.user!.id, params.data.id);
    switch (result.kind) {
      case 'confirmed':
        return reply.code(200).send(toView(result.reservation));
      case 'declined':
        return reply.code(402).send({ error: 'payment_declined', reservation: toView(result.reservation) });
      case 'pending':
        return reply.code(202).send(toView(result.reservation));
      case 'circuit_open':
        return reply
          .code(503)
          .header('retry-after', String(result.retryAfterSeconds))
          .send({ error: 'payment_unavailable', message: 'Payments are unavailable; your seats stay held. Try again.' });
      case 'not_found':
        return reply.code(404).send({ error: 'reservation_not_found' });
      case 'not_payable':
        return reply.code(409).send({ error: `reservation_${result.reason}`, reservation: toView(result.reservation) });
    }
  });

  // Internal: what the demo panel shows, reached only through the gateway's admin routes.
  app.get('/admin/status', async () => {
    const { rows } = await options.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox WHERE published_at IS NULL');
    return { circuit: payments.circuitState, outboxPending: rows[0]!.n, seatLockStrategy: seatLock.strategy };
  });

  // Internal: the Catalog composes the seat map from the layout and these states.
  app.get('/internal/sessions/:id/seats', async (request, reply) => {
    const params = IdParams.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'session_not_found' });
    const seats = await reservations.seatStates(params.data.id);
    if (seats.length === 0) return reply.code(404).send({ error: 'session_not_found' });
    return { sessionId: params.data.id, seats };
  });

  return Object.assign(app, { saga, payments });
}
