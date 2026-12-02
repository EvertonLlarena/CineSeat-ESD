import { MOVIES, SEATS, SESSIONS } from '@cineseat/contracts';
import { withTransaction, type Pool } from '@cineseat/service-kit';

/** Loads the shared seed. Safe to run on every start and from several replicas. */
export async function seedCatalog(pool: Pool): Promise<void> {
  await withTransaction(pool, async (client) => {
    for (const movie of MOVIES) {
      await client.query(
        `INSERT INTO movies (id, title, synopsis, duration_minutes, rating) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [movie.id, movie.title, movie.synopsis, movie.durationMinutes, movie.rating],
      );
    }
    for (const session of SESSIONS) {
      await client.query(
        `INSERT INTO sessions (id, movie_id, room, starts_at, price_cents) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO NOTHING`,
        [session.id, session.movieId, session.room, session.startsAt, session.priceCents],
      );
      await client.query(
        `INSERT INTO seats (session_id, seat_id, row_label, seat_number)
         SELECT $1, s.id, s.row_label, s.seat_number
         FROM unnest($2::text[], $3::text[], $4::int[]) AS s (id, row_label, seat_number)
         ON CONFLICT DO NOTHING`,
        [session.id, SEATS.map((s) => s.id), SEATS.map((s) => s.row), SEATS.map((s) => s.number)],
      );
    }
  });
}
