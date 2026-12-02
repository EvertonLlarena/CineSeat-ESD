import { createService, type Pool } from '@cineseat/service-kit';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SeatEvents } from './live.js';
import type { SeatMapService } from './seat-map.js';

export interface CatalogOptions {
  pool: Pool;
  /** Built with the app's metrics registry. */
  createSeatMap(app: FastifyInstance): { seatMap: SeatMapService; events: SeatEvents };
  keepAliveMs?: number;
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

export function buildApp({ pool, createSeatMap, keepAliveMs = 15_000, logger }: CatalogOptions) {
  const app = createService({ name: 'catalog', logger });
  const { seatMap, events } = createSeatMap(app);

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

  app.get('/sessions/:id/seat-map', async (request, reply) => {
    const params = SessionParams.safeParse(request.params);
    if (!params.success) return reply.code(404).send({ error: 'session_not_found' });
    try {
      const result = await seatMap.get(params.data.id);
      if (!result) return reply.code(404).send({ error: 'session_not_found' });
      return reply.header('x-cache', result.cache).send(result.map);
    } catch (error) {
      request.log.warn({ err: error }, 'seat states unavailable');
      return reply.code(503).send({ error: 'seat_states_unavailable', message: 'Seat availability is temporarily unavailable' });
    }
  });

  // Live seat changes as Server-Sent Events. The browser reconnects on its own.
  app.get('/sessions/:id/events', async (request, reply) => {
    const params = SessionParams.safeParse(request.params);
    if (!params.success || !(await seatMap.exists(params.data.id))) return reply.code(404).send({ error: 'session_not_found' });

    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    stream.write('retry: 3000\n\n');
    const unsubscribe = events.subscribe(params.data.id, (change) => {
      stream.write(`event: seats\ndata: ${JSON.stringify(change)}\n\n`);
    });
    const keepAlive = setInterval(() => stream.write(': keep-alive\n\n'), keepAliveMs);
    request.raw.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  return Object.assign(app, { seatMap, events });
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
