import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from '@cineseat/service-kit';
import type { PaymentPort } from './payment-client.js';
import type { PurchaseSaga } from './saga.js';

/**
 * Settles what the request path left behind (ADR-002): holds past their deadline are
 * released, and payments whose outcome is unknown are looked up and then confirmed,
 * or voided and released. Replicas share unknown payments through SKIP LOCKED and a lease.
 */
export class Sweeper {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    private readonly pool: Pool,
    private readonly saga: PurchaseSaga,
    private readonly payments: PaymentPort,
    private readonly log: FastifyBaseLogger,
    private readonly options: { intervalMs: number; leaseSeconds: number },
  ) {}

  start(): void {
    const tick = () => {
      this.running = this.sweep()
        .catch((error: unknown) => this.log.error({ err: error }, 'sweep failed'))
        .finally(() => {
          if (this.timer) this.timer = setTimeout(tick, this.options.intervalMs);
        });
    };
    this.timer = setTimeout(tick, this.options.intervalMs);
  }

  async stop(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  async sweep(): Promise<void> {
    await this.releaseExpiredHolds();
    await this.settleUnknownPayments();
  }

  private async releaseExpiredHolds(): Promise<void> {
    // Two replicas may pick the same hold; release() is a conditional update, so only one applies it.
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT id FROM reservations WHERE status = 'HELD' AND expires_at <= now() ORDER BY expires_at LIMIT 200`,
    );
    for (const { id } of rows) await this.saga.release(id, 'expired', ['HELD']);
  }

  private async settleUnknownPayments(): Promise<void> {
    // Claim with a lease, so another replica does not settle the same reservation at once.
    const { rows } = await this.pool.query<{ id: string }>(
      `UPDATE reservations SET expires_at = now() + make_interval(secs => $1)
       WHERE id IN (
         SELECT id FROM reservations WHERE status = 'PAYMENT_PENDING' AND expires_at <= now()
         ORDER BY expires_at LIMIT 50 FOR UPDATE SKIP LOCKED)
       RETURNING id`,
      [this.options.leaseSeconds],
    );
    for (const { id } of rows) {
      try {
        await this.settle(id);
      } catch (error) {
        this.log.warn({ err: error, reservationId: id }, 'payment still unreachable, retrying after the lease');
      }
    }
  }

  private async settle(reservationId: string): Promise<void> {
    const status = await this.payments.lookup(reservationId);
    if (status === 'APPROVED') {
      await this.saga.confirm(reservationId);
      return;
    }
    if (status === 'DECLINED') {
      await this.saga.release(reservationId, 'payment_declined', ['PAYMENT_PENDING']);
      return;
    }
    // Not found or already voided: void first, so a charge still in flight cannot land
    // after the seats are released. A charge that landed meanwhile is refunded.
    const final = await this.payments.void(reservationId);
    await this.saga.release(reservationId, final === 'DECLINED' ? 'payment_declined' : 'payment_voided', ['PAYMENT_PENDING']);
  }
}
