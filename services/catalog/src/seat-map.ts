import { Counter, Histogram, type Pool, type Registry } from '@cineseat/service-kit';
import type { Redis } from 'ioredis';

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'SOLD';
export interface SeatState {
  id: string;
  status: SeatStatus;
}

/** Where seat states come from: the Reservations service, which owns them (ADR-001). */
export interface SeatStateSource {
  fetch(sessionId: string): Promise<SeatState[]>;
}

export function httpSeatStates(baseUrl: string, timeoutMs = 1000): SeatStateSource {
  return {
    async fetch(sessionId) {
      const response = await fetch(`${baseUrl}/internal/sessions/${sessionId}/seats`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`reservations answered ${response.status}`);
      return ((await response.json()) as { seats: SeatState[] }).seats;
    },
  };
}

export interface SeatMap {
  sessionId: string;
  rows: { label: string; seats: { id: string; number: number; status: SeatStatus }[] }[];
  counts: Record<SeatStatus, number>;
  generatedAt: string;
}

export type CacheResult = 'hit' | 'miss' | 'disabled';

interface Layout {
  rows: { label: string; numbers: number[] }[];
}

/**
 * The seat map joins this service's room layout with the seat states owned by
 * Reservations (API Composition), cached in Redis with Cache-Aside. Events invalidate
 * the entry; the TTL only bounds staleness if an event is lost. Concurrent misses for
 * one session share a single rebuild, so an expiring entry cannot stampede Reservations.
 */
export class SeatMapService {
  private readonly layouts = new Map<string, Layout | null>();
  private readonly inflight = new Map<string, Promise<SeatMap>>();
  private readonly requests: Counter;
  private readonly buildTime: Histogram;

  constructor(
    private readonly pool: Pool,
    private readonly source: SeatStateSource,
    private readonly redis: Redis | undefined,
    private readonly options: { enabled: boolean; ttlSeconds: number },
    registry: Registry,
  ) {
    this.requests = new Counter({
      name: 'seatmap_requests_total',
      help: 'Seat map requests by cache result',
      labelNames: ['cache'],
      registers: [registry],
    });
    this.buildTime = new Histogram({
      name: 'seatmap_build_seconds',
      help: 'Time to compose a seat map from the layout and the seat states',
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
      registers: [registry],
    });
  }

  async get(sessionId: string): Promise<{ map: SeatMap; cache: CacheResult } | undefined> {
    const layout = await this.layout(sessionId);
    if (!layout) return undefined;

    const caching = this.options.enabled && this.redis !== undefined;
    if (caching) {
      const cached = await this.redis!.get(key(sessionId)).catch(() => null); // Redis down: just a miss
      if (cached) {
        this.requests.inc({ cache: 'hit' });
        return { map: JSON.parse(cached) as SeatMap, cache: 'hit' };
      }
    }

    let build = this.inflight.get(sessionId);
    if (!build) {
      build = this.build(sessionId, layout, caching).finally(() => this.inflight.delete(sessionId));
      this.inflight.set(sessionId, build);
    }
    const cache: CacheResult = caching ? 'miss' : 'disabled';
    this.requests.inc({ cache });
    return { map: await build, cache };
  }

  async invalidate(sessionId: string): Promise<void> {
    await this.redis?.del(key(sessionId)).catch(() => undefined);
  }

  async exists(sessionId: string): Promise<boolean> {
    return (await this.layout(sessionId)) !== undefined;
  }

  private async build(sessionId: string, layout: Layout, caching: boolean): Promise<SeatMap> {
    const stop = this.buildTime.startTimer();
    const states = new Map((await this.source.fetch(sessionId)).map((s) => [s.id, s.status]));
    const counts: Record<SeatStatus, number> = { AVAILABLE: 0, HELD: 0, SOLD: 0 };
    const rows = layout.rows.map((row) => ({
      label: row.label,
      seats: row.numbers.map((number) => {
        const id = `${row.label}${number}`;
        const status = states.get(id) ?? 'SOLD'; // unknown to Reservations: never offer it
        counts[status] += 1;
        return { id, number, status };
      }),
    }));
    const map: SeatMap = { sessionId, rows, counts, generatedAt: new Date().toISOString() };
    if (caching) await this.redis!.set(key(sessionId), JSON.stringify(map), 'EX', this.options.ttlSeconds).catch(() => undefined);
    stop();
    return map;
  }

  /** Layouts never change at runtime, so they are kept in memory after the first read. */
  private async layout(sessionId: string): Promise<Layout | undefined> {
    if (!this.layouts.has(sessionId)) {
      const { rows } = await this.pool.query<{ row_label: string; numbers: number[] }>(
        `SELECT row_label, array_agg(seat_number ORDER BY seat_number) AS numbers
         FROM seats WHERE session_id = $1 GROUP BY row_label ORDER BY row_label`,
        [sessionId],
      );
      this.layouts.set(sessionId, rows.length ? { rows: rows.map((r) => ({ label: r.row_label, numbers: r.numbers })) } : null);
    }
    return this.layouts.get(sessionId) ?? undefined;
  }
}

const key = (sessionId: string) => `seatmap:${sessionId}`;
