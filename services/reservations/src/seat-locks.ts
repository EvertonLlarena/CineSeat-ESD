import { randomUUID } from 'node:crypto';
import type { PoolClient } from '@cineseat/service-kit';
import type { Redis } from 'ioredis';

/** How concurrent requests for the same seat are decided (ADR-001, experiment E1). */
export const SEAT_LOCK_STRATEGIES = ['conditional', 'for_update', 'redis'] as const;
export type SeatLockStrategy = (typeof SEAT_LOCK_STRATEGIES)[number];

export class SeatUnavailable extends Error {
  constructor(readonly seatId: string) {
    super(`seat ${seatId} is not available`);
  }
}

export interface SeatHold {
  reservationId: string;
  sessionId: string;
  expiresAt: Date;
}

export interface SeatLock {
  readonly strategy: SeatLockStrategy;
  /** Runs the reservation's transaction while holding what the strategy needs outside the database. */
  around<T>(sessionId: string, seatIds: readonly string[], transaction: () => Promise<T>): Promise<T>;
  /** Holds one seat for the reservation inside its transaction, or throws SeatUnavailable. */
  take(client: PoolClient, hold: SeatHold, seatId: string): Promise<void>;
}

// A seat can be taken when it is free or when its hold has already expired.
const AVAILABLE = `(status = 'AVAILABLE' OR (status = 'HELD' AND hold_expires_at < now()))`;

async function markHeld(client: PoolClient, hold: SeatHold, seatId: string, condition = ''): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE session_seats SET status = 'HELD', reservation_id = $1, hold_expires_at = $2, updated_at = now()
     WHERE session_id = $3 AND seat_id = $4 ${condition}`,
    [hold.reservationId, hold.expiresAt, hold.sessionId, seatId],
  );
  return rowCount ?? 0;
}

/** Reads the seat (locking its row when asked), checks it in the application, then updates it. */
async function checkThenUpdate(client: PoolClient, hold: SeatHold, seatId: string, lockRow: boolean): Promise<void> {
  const { rows } = await client.query<{ available: boolean }>(
    `SELECT ${AVAILABLE} AS available FROM session_seats WHERE session_id = $1 AND seat_id = $2${lockRow ? ' FOR UPDATE' : ''}`,
    [hold.sessionId, seatId],
  );
  if (!rows[0]?.available) throw new SeatUnavailable(seatId);
  await markHeld(client, hold, seatId);
}

/** The default: one conditional UPDATE decides, with no lock held between read and write. */
export const conditionalLock: SeatLock = {
  strategy: 'conditional',
  around: (_sessionId, _seatIds, transaction) => transaction(),
  async take(client, hold, seatId) {
    if ((await markHeld(client, hold, seatId, `AND ${AVAILABLE}`)) !== 1) throw new SeatUnavailable(seatId);
  },
};

/** Pessimistic locking in Postgres: SELECT ... FOR UPDATE, then the update. */
export const forUpdateLock: SeatLock = {
  strategy: 'for_update',
  around: (_sessionId, _seatIds, transaction) => transaction(),
  take: (client, hold, seatId) => checkThenUpdate(client, hold, seatId, true),
};

const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/**
 * A distributed lock per seat in Redis (SET NX PX), taken in the fixed seat order before the
 * transaction and released after it. Inside the lock the database update is unconditional,
 * so the lock alone protects the seat. A seat whose lock is taken is answered as unavailable
 * at once, without waiting. Only its own token releases a lock, so an expired lock that
 * another request took over is never deleted.
 */
export function redisLock(redis: Redis, ttlMs = 5000): SeatLock {
  return {
    strategy: 'redis',
    async around(sessionId, seatIds, transaction) {
      const token = randomUUID();
      const held: string[] = [];
      // If Redis is unreachable here, the lock simply expires after ttlMs.
      const release = () => Promise.all(held.map((key) => redis.eval(RELEASE, 1, key, token).catch(() => undefined)));
      try {
        for (const seatId of seatIds) {
          const key = `seat-lock:${sessionId}:${seatId}`;
          if ((await redis.set(key, token, 'PX', ttlMs, 'NX')) !== 'OK') throw new SeatUnavailable(seatId);
          held.push(key);
        }
        return await transaction();
      } finally {
        await release();
      }
    },
    take: (client, hold, seatId) => checkThenUpdate(client, hold, seatId, false),
  };
}

export function parseStrategy(value: string | undefined): SeatLockStrategy {
  const strategy = (value ?? 'conditional') as SeatLockStrategy;
  if (!SEAT_LOCK_STRATEGIES.includes(strategy)) {
    throw new Error(`SEAT_LOCK_STRATEGY must be one of ${SEAT_LOCK_STRATEGIES.join(', ')}, not "${value}"`);
  }
  return strategy;
}

export function createSeatLock(strategy: SeatLockStrategy, redis?: Redis, ttlMs?: number): SeatLock {
  if (strategy === 'conditional') return conditionalLock;
  if (strategy === 'for_update') return forUpdateLock;
  if (!redis) throw new Error('SEAT_LOCK_STRATEGY=redis needs REDIS_URL');
  return redisLock(redis, ttlMs);
}
