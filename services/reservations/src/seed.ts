import { SEATS, SESSIONS } from '@cineseat/contracts';
import type { Pool } from '@cineseat/service-kit';

/** Creates the seats of every seeded session. Safe on every start and from several replicas. */
export async function seedSeats(pool: Pool): Promise<void> {
  await pool.query(
    `INSERT INTO session_seats (session_id, seat_id)
     SELECT session_id, seat_id FROM unnest($1::uuid[]) AS session_id CROSS JOIN unnest($2::text[]) AS seat_id
     ON CONFLICT DO NOTHING`,
    [SESSIONS.map((s) => s.id), SEATS.map((s) => s.id)],
  );
}
