import { createService, type Pool } from '@cineseat/service-kit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export interface CatalogOptions {
  pool: Pool;
  logger?: boolean;
}

const SessionParams = z.object({ id: z.uuid() });

interface SessionRow {
  id: string;
  room: string;
  starts_at: Date;
  price_cents: number;
  movie_id: string;
  title: string;
  synopsis: string;
  duration_minutes: number;
  rating: string;
}

export function buildApp({ pool, logger }: CatalogOptions): FastifyInstance {
  const app = createService({ name: 'catalog', logger });

  app.get('/movies', async () => {
    const { rows } = await pool.query<SessionRow>(
      `SELECT s.id, s.room, s.starts_at, s.price_cents, m.id AS movie_id, m.title, m.synopsis, m.duration_minutes, m.rating
       FROM movies m JOIN sessions s ON s.movie_id = m.id
       ORDER BY m.title, s.starts_at`,
    );
    const movies = new Map<string, ReturnType<typeof toMovie> & { sessions: ReturnType<typeof toSessionSummary>[] }>();
    for (const row of rows) {
      const movie = movies.get(row.movie_id) ?? { ...toMovie(row), sessions: [] };
      movie.sessions.push(toSessionSummary(row));
      movies.set(row.movie_id, movie);
    }
    return { movies: [...movies.values()] };
  });

  app.get('/sessions/:id', async (request, reply) => {
    const params = SessionParams.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'session_not_found' });

    const { rows } = await pool.query<SessionRow>(
      `SELECT s.id, s.room, s.starts_at, s.price_cents, m.id AS movie_id, m.title, m.synopsis, m.duration_minutes, m.rating
       FROM sessions s JOIN movies m ON m.id = s.movie_id WHERE s.id = $1`,
      [params.data.id],
    );
    const row = rows[0];
    if (!row) return reply.code(404).send({ error: 'session_not_found' });

    const layout = await pool.query<{ row_label: string; seats: number }>(
      `SELECT row_label, count(*)::int AS seats FROM seats WHERE session_id = $1 GROUP BY row_label ORDER BY row_label`,
      [row.id],
    );
    return {
      ...toSessionSummary(row),
      movie: toMovie(row),
      layout: { rows: layout.rows.map((r) => ({ label: r.row_label, seats: r.seats })) },
    };
  });

  return app;
}

function toMovie(row: SessionRow) {
  return {
    id: row.movie_id,
    title: row.title,
    synopsis: row.synopsis,
    durationMinutes: row.duration_minutes,
    rating: row.rating,
  };
}

function toSessionSummary(row: SessionRow) {
  return { id: row.id, room: row.room, startsAt: row.starts_at.toISOString(), priceCents: row.price_cents };
}
