import { withTransaction, type Pool, type PoolClient } from '@cineseat/service-kit';
import { enqueue, newEvent } from './events.js';
import type { ReservationMetrics } from './metrics.js';
import type { PaymentPort } from './payment-client.js';
import type { ReservationRow } from './reservations.js';

export type ReleaseReason = 'expired' | 'payment_declined' | 'payment_voided';

export type PayResult =
  | { kind: 'confirmed'; reservation: ReservationRow }
  | { kind: 'declined'; reservation: ReservationRow }
  | { kind: 'pending'; reservation: ReservationRow }
  | { kind: 'circuit_open'; retryAfterSeconds: number }
  | { kind: 'not_found' }
  | { kind: 'not_payable'; reservation: ReservationRow; reason: 'expired' | 'released' };

/**
 * The orchestrated SAGA of ADR-002: HELD → PAYMENT_PENDING → CONFIRMED or RELEASED.
 * Every state change is a conditional update, so replicas and the sweeper never
 * apply the same transition twice.
 */
export class PurchaseSaga {
  constructor(
    private readonly pool: Pool,
    private readonly payments: PaymentPort,
    private readonly metrics: ReservationMetrics,
    private readonly paymentGraceSeconds: number,
  ) {}

  async pay(userId: string, reservationId: string): Promise<PayResult> {
    if (this.payments.circuitOpen) return this.circuitOpen();

    const claim = await withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<ReservationRow & { active: boolean }>(
        'SELECT *, expires_at > now() AS active FROM reservations WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [reservationId, userId],
      );
      const current = rows[0];
      if (!current) return { kind: 'not_found' as const };
      if (current.status !== 'HELD' || !current.active) return { kind: 'unchanged' as const, reservation: current };

      // The deadline moves forward and the seats stop expiring while the charge runs.
      const updated = await client.query<ReservationRow>(
        `UPDATE reservations SET status = 'PAYMENT_PENDING', expires_at = now() + make_interval(secs => $2), updated_at = now()
         WHERE id = $1 RETURNING *`,
        [reservationId, this.paymentGraceSeconds],
      );
      await client.query(`UPDATE session_seats SET hold_expires_at = NULL WHERE reservation_id = $1 AND status = 'HELD'`, [reservationId]);
      return { kind: 'claimed' as const, reservation: updated.rows[0]!, previousExpiresAt: current.expires_at };
    });

    if (claim.kind === 'not_found') return claim;
    if (claim.kind === 'unchanged') return this.describe(claim.reservation);

    const reservation = claim.reservation;
    const charge = await this.payments.charge(reservation.id, reservation.amount_cents);
    switch (charge.outcome) {
      case 'approved': {
        const confirmed = await this.confirm(reservation.id);
        return confirmed ? { kind: 'confirmed', reservation: confirmed } : this.describe(await this.reload(reservation.id));
      }
      case 'declined': {
        const released = await this.release(reservation.id, 'payment_declined', ['PAYMENT_PENDING']);
        return released ? { kind: 'declined', reservation: released } : this.describe(await this.reload(reservation.id));
      }
      case 'circuit_open':
        // No charge was attempted: give the hold back as it was.
        await this.restoreHold(reservation.id, claim.previousExpiresAt);
        return this.circuitOpen();
      case 'unknown':
        // The charge may have happened. The sweeper settles it after the grace period.
        this.metrics.outcomes.inc({ outcome: 'payment_unknown' });
        return { kind: 'pending', reservation };
    }
  }

  async confirm(reservationId: string): Promise<ReservationRow | undefined> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<ReservationRow>(
        `UPDATE reservations SET status = 'CONFIRMED', updated_at = now()
         WHERE id = $1 AND status = 'PAYMENT_PENDING' RETURNING *`,
        [reservationId],
      );
      const reservation = rows[0];
      if (!reservation) return undefined;
      await client.query(
        `UPDATE session_seats SET status = 'SOLD', hold_expires_at = NULL, updated_at = now()
         WHERE reservation_id = $1 AND status = 'HELD'`,
        [reservationId],
      );
      await enqueue(
        client,
        newEvent('reservation.confirmed', {
          ...this.identity(reservation),
          amountCents: reservation.amount_cents,
        }),
      );
      this.metrics.outcomes.inc({ outcome: 'confirmed' });
      return reservation;
    });
  }

  /** Releases the seats that still belong to the reservation and records why. */
  async release(reservationId: string, reason: ReleaseReason, from: ReservationRow['status'][]): Promise<ReservationRow | undefined> {
    return withTransaction(this.pool, async (client) => {
      const { rows } = await client.query<ReservationRow>(
        `UPDATE reservations SET status = 'RELEASED', release_reason = $2, released_at = now(), updated_at = now()
         WHERE id = $1 AND status = ANY($3) RETURNING *`,
        [reservationId, reason, from],
      );
      const reservation = rows[0];
      if (!reservation) return undefined;
      const seats = await client.query<{ seat_id: string }>(
        `UPDATE session_seats SET status = 'AVAILABLE', reservation_id = NULL, hold_expires_at = NULL, updated_at = now()
         WHERE reservation_id = $1 AND status = 'HELD' RETURNING seat_id`,
        [reservationId],
      );
      await this.enqueueRelease(client, reservation, seats.rows.map((r) => r.seat_id), reason);
      this.metrics.outcomes.inc({ outcome: reason === 'expired' ? 'expired' : reason });
      if (reason === 'expired' && reservation.released_at) {
        this.metrics.releaseDelay.observe((reservation.released_at.getTime() - reservation.expires_at.getTime()) / 1000);
      }
      return reservation;
    });
  }

  private async enqueueRelease(client: PoolClient, reservation: ReservationRow, seatIds: string[], reason: ReleaseReason) {
    if (seatIds.length > 0) {
      await enqueue(
        client,
        newEvent('seat.released', { sessionId: reservation.session_id, reservationId: reservation.id, seatIds, reason }),
      );
    }
    await enqueue(client, newEvent('reservation.cancelled', { ...this.identity(reservation), reason }));
  }

  private async restoreHold(reservationId: string, expiresAt: Date): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const { rowCount } = await client.query(
        `UPDATE reservations SET status = 'HELD', expires_at = $2, updated_at = now() WHERE id = $1 AND status = 'PAYMENT_PENDING'`,
        [reservationId, expiresAt],
      );
      if (rowCount) {
        await client.query(`UPDATE session_seats SET hold_expires_at = $2 WHERE reservation_id = $1 AND status = 'HELD'`, [reservationId, expiresAt]);
      }
    });
  }

  private identity(reservation: ReservationRow) {
    return {
      sessionId: reservation.session_id,
      reservationId: reservation.id,
      seatIds: reservation.seat_ids,
      userId: reservation.user_id,
      userEmail: reservation.user_email,
      userName: reservation.user_name,
    };
  }

  private async reload(reservationId: string): Promise<ReservationRow> {
    const { rows } = await this.pool.query<ReservationRow>('SELECT * FROM reservations WHERE id = $1', [reservationId]);
    return rows[0]!;
  }

  private describe(reservation: ReservationRow): PayResult {
    switch (reservation.status) {
      case 'CONFIRMED':
        return { kind: 'confirmed', reservation };
      case 'PAYMENT_PENDING':
        return { kind: 'pending', reservation };
      case 'RELEASED':
        return { kind: 'not_payable', reservation, reason: 'released' };
      case 'HELD':
        return { kind: 'not_payable', reservation, reason: 'expired' };
    }
  }

  private circuitOpen(): PayResult {
    this.metrics.outcomes.inc({ outcome: 'circuit_open' });
    return { kind: 'circuit_open', retryAfterSeconds: this.payments.retryAfterSeconds };
  }
}
