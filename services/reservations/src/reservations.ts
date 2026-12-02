import { randomUUID } from 'node:crypto';
import { SESSIONS, type CreateReservationRequest, type ReservationStatus } from '@cineseat/contracts';
import { withTransaction, type AuthUser, type Pool, type PoolClient } from '@cineseat/service-kit';
import { enqueue, newEvent } from './events.js';
import type { ReservationMetrics } from './metrics.js';

export interface ReservationRow {
  id: string;
  user_id: string;
  user_email: string;
  user_name: string;
  session_id: string;
  seat_ids: string[];
  amount_cents: number;
  status: ReservationStatus;
  release_reason: string | null;
  expires_at: Date;
  idempotency_key: string;
  created_at: Date;
  released_at: Date | null;
}

export function toView(row: ReservationRow) {
  return {
    id: row.id,
    sessionId: row.session_id,
    seatIds: row.seat_ids,
    amountCents: row.amount_cents,
    status: row.status,
    releaseReason: row.release_reason,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
  };
}

export type CreateResult =
  | { kind: 'created'; reservation: ReservationRow }
  | { kind: 'existing'; reservation: ReservationRow }
  | { kind: 'conflict'; seatId: string }
  | { kind: 'key_reused' }
  | { kind: 'session_not_found' };

class SeatUnavailable extends Error {
  constructor(readonly seatId: string) {
    super(`seat ${seatId} is not available`);
  }
}

/** Seats sort by row, then number, so every request locks them in the same order. */
export function compareSeats(a: string, b: string): number {
  return a[0]!.localeCompare(b[0]!) || Number(a.slice(1)) - Number(b.slice(1));
}

export class Reservations {
  constructor(
    private readonly pool: Pool,
    private readonly metrics: ReservationMetrics,
    private readonly holdSeconds: number,
  ) {}

  /**
   * Holds every requested seat or none. Each seat is taken by a conditional update
   * (ADR-001); the idempotency key makes a retried request return the same reservation.
   */
  async create(user: AuthUser, input: CreateReservationRequest, idempotencyKey: string): Promise<CreateResult> {
    const session = SESSIONS.find((s) => s.id === input.sessionId);
    if (!session) return { kind: 'session_not_found' };
    const seatIds = [...input.seatIds].sort(compareSeats);

    const previous = await this.findByKey(user.id, idempotencyKey);
    if (previous) return this.replay(previous, input.sessionId, seatIds);

    try {
      const reservation = await withTransaction(this.pool, async (client) => {
        const { rows } = await client.query<ReservationRow>(
          `INSERT INTO reservations
             (id, user_id, user_email, user_name, session_id, seat_ids, amount_cents, status, expires_at, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'HELD', date_trunc('milliseconds', now() + make_interval(secs => $8)), $9)
           RETURNING *`,
          [randomUUID(), user.id, user.email, user.name, session.id, seatIds, session.priceCents * seatIds.length, this.holdSeconds, idempotencyKey],
        );
        const created = rows[0]!;
        for (const seatId of seatIds) await this.takeSeat(client, created, seatId);
        await enqueue(
          client,
          newEvent('seat.held', {
            sessionId: created.session_id,
            reservationId: created.id,
            seatIds,
            holdExpiresAt: created.expires_at.toISOString(),
          }),
        );
        return created;
      });
      this.metrics.outcomes.inc({ outcome: 'held' });
      return { kind: 'created', reservation };
    } catch (error) {
      if (error instanceof SeatUnavailable) {
        this.metrics.outcomes.inc({ outcome: 'conflict' });
        return { kind: 'conflict', seatId: error.seatId };
      }
      // A concurrent retry with the same key committed first.
      if ((error as { code?: string }).code === '23505') {
        const winner = await this.findByKey(user.id, idempotencyKey);
        if (winner) return this.replay(winner, input.sessionId, seatIds);
      }
      throw error;
    }
  }

  async get(id: string): Promise<ReservationRow | undefined> {
    const { rows } = await this.pool.query<ReservationRow>('SELECT * FROM reservations WHERE id = $1', [id]);
    return rows[0];
  }

  async listForUser(userId: string): Promise<ReservationRow[]> {
    const { rows } = await this.pool.query<ReservationRow>(
      'SELECT * FROM reservations WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
      [userId],
    );
    return rows;
  }

  /** Seat states for the seat map. An expired hold already counts as available. */
  async seatStates(sessionId: string): Promise<{ id: string; status: string }[]> {
    const { rows } = await this.pool.query<{ seat_id: string; status: string }>(
      `SELECT seat_id,
              CASE WHEN status = 'HELD' AND hold_expires_at < now() THEN 'AVAILABLE' ELSE status END AS status
       FROM session_seats WHERE session_id = $1`,
      [sessionId],
    );
    return rows.map((r) => ({ id: r.seat_id, status: r.status })).sort((a, b) => compareSeats(a.id, b.id));
  }

  private async takeSeat(client: PoolClient, reservation: ReservationRow, seatId: string): Promise<void> {
    const { rowCount } = await client.query(
      `UPDATE session_seats
       SET status = 'HELD', reservation_id = $1, hold_expires_at = $2, updated_at = now()
       WHERE session_id = $3 AND seat_id = $4
         AND (status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at < now()))`,
      [reservation.id, reservation.expires_at, reservation.session_id, seatId],
    );
    if (rowCount !== 1) throw new SeatUnavailable(seatId);
  }

  private async findByKey(userId: string, key: string): Promise<ReservationRow | undefined> {
    const { rows } = await this.pool.query<ReservationRow>(
      'SELECT * FROM reservations WHERE user_id = $1 AND idempotency_key = $2',
      [userId, key],
    );
    return rows[0];
  }

  private replay(previous: ReservationRow, sessionId: string, seatIds: string[]): CreateResult {
    const same = previous.session_id === sessionId && previous.seat_ids.join(',') === seatIds.join(',');
    return same ? { kind: 'existing', reservation: previous } : { kind: 'key_reused' };
  }
}
