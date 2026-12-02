import { parseOrReply } from '@cineseat/contracts';
import { Counter, createService, type Pool } from '@cineseat/service-kit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Faults, NO_FAULTS } from './faults.js';

export type PaymentStatus = 'APPROVED' | 'DECLINED' | 'VOIDED' | 'REFUNDED';

export interface PaymentOptions {
  pool: Pool;
  faults?: Faults;
  random?: () => number;
  logger?: boolean;
}

const ChargeRequest = z.object({
  reservationId: z.uuid(),
  amountCents: z.number().int().nonnegative(),
});
const ReservationParams = z.object({ reservationId: z.uuid() });

export function buildApp({ pool, faults: initialFaults = NO_FAULTS, random = Math.random, logger }: PaymentOptions): FastifyInstance {
  const app = createService({ name: 'payment', logger });
  let faults = initialFaults;
  const outcomes = new Counter({
    name: 'payments_total',
    help: 'Charge attempts by result',
    labelNames: ['result'],
    registers: [app.metrics],
  });

  app.post('/payments', async (request, reply) => {
    const body = parseOrReply(ChargeRequest, request.body, reply);
    if (!body) return reply;

    if (faults.latencyMs > 0) await sleep(faults.latencyMs);
    if (random() < faults.errorRate) {
      outcomes.inc({ result: 'error' });
      return reply.code(500).send({ error: 'injected_failure' });
    }

    const decided: PaymentStatus = random() < faults.declineRate ? 'DECLINED' : 'APPROVED';
    const inserted = await pool.query<{ status: PaymentStatus }>(
      `INSERT INTO payments (reservation_id, amount_cents, status) VALUES ($1, $2, $3)
       ON CONFLICT (reservation_id) DO NOTHING RETURNING status`,
      [body.reservationId, body.amountCents, decided],
    );
    if (inserted.rows[0]) {
      outcomes.inc({ result: decided.toLowerCase() });
      return reply.code(201).send({ reservationId: body.reservationId, status: decided });
    }

    // Retried or late charge: answer with what was decided before.
    const existing = await findStatus(pool, body.reservationId);
    if (existing === 'VOIDED' || existing === 'REFUNDED') {
      outcomes.inc({ result: 'rejected_voided' });
      return reply.code(409).send({ error: 'payment_voided', reservationId: body.reservationId, status: existing });
    }
    outcomes.inc({ result: 'replayed' });
    return reply.code(200).send({ reservationId: body.reservationId, status: existing });
  });

  app.get('/payments/:reservationId', async (request, reply) => {
    const params = ReservationParams.safeParse(request.params);
    const status = params.success ? await findStatus(pool, params.data.reservationId) : undefined;
    if (!status) return reply.code(404).send({ error: 'payment_not_found' });
    return { reservationId: params.data!.reservationId, status };
  });

  // Cancels whatever happened: refunds an approved charge, or leaves a tombstone so a
  // charge still in flight is refused. Idempotent.
  app.post('/payments/:reservationId/void', async (request, reply) => {
    const params = ReservationParams.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'payment_not_found' });
    const { rows } = await pool.query<{ status: PaymentStatus }>(
      `INSERT INTO payments (reservation_id, status) VALUES ($1, 'VOIDED')
       ON CONFLICT (reservation_id) DO UPDATE
         SET status = CASE WHEN payments.status = 'APPROVED' THEN 'REFUNDED' ELSE payments.status END,
             updated_at = now()
       RETURNING status`,
      [params.data.reservationId],
    );
    return { reservationId: params.data.reservationId, status: rows[0]!.status };
  });

  app.get('/admin/faults', async () => faults);

  app.put('/admin/faults', async (request, reply) => {
    const body = parseOrReply(Faults, request.body, reply);
    if (!body) return reply;
    faults = body;
    request.log.info({ faults }, 'payment faults changed');
    return faults;
  });

  return app;
}

async function findStatus(pool: Pool, reservationId: string): Promise<PaymentStatus | undefined> {
  const { rows } = await pool.query<{ status: PaymentStatus }>('SELECT status FROM payments WHERE reservation_id = $1', [reservationId]);
  return rows[0]?.status;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
