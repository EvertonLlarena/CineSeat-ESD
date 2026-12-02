import { describe, expect, it } from 'vitest';
import { MOVIES, SEATS, SESSIONS, SeatId } from '../src/index.js';

describe('seed', () => {
  it('has a 10 by 12 room with valid, unique seat ids', () => {
    expect(SEATS).toHaveLength(120);
    expect(new Set(SEATS.map((s) => s.id)).size).toBe(120);
    expect(SEATS.every((s) => SeatId.safeParse(s.id).success)).toBe(true);
  });

  it('links every session to a seeded movie', () => {
    const movieIds = new Set(MOVIES.map((m) => m.id));
    expect(SESSIONS.every((s) => movieIds.has(s.movieId))).toBe(true);
  });
});
