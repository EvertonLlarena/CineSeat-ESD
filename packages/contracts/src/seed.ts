/**
 * Shared seed data. Catalog and Reservations both load it, so the seats each
 * service knows about always match (see ADR-001, "controlled duplication").
 */
export const ROWS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;
export const SEATS_PER_ROW = 12;

export interface SeedSeat {
  id: string;
  row: string;
  number: number;
}

export const SEATS: readonly SeedSeat[] = ROWS.flatMap((row) =>
  Array.from({ length: SEATS_PER_ROW }, (_, index) => ({
    id: `${row}${index + 1}`,
    row,
    number: index + 1,
  })),
);

export interface SeedMovie {
  id: string;
  title: string;
  synopsis: string;
  durationMinutes: number;
  rating: string;
}

export const MOVIES: readonly SeedMovie[] = [
  {
    id: '3f6c1d2e-7a4b-4c8d-9e1f-2a3b4c5d6e7f',
    title: 'A Última Sessão',
    synopsis:
      'Na noite de estreia, uma projecionista descobre que o filme exibido muda a cada sessão.',
    durationMinutes: 118,
    rating: '14',
  },
  {
    id: '8b2e4f6a-1c3d-4e5f-a7b9-0c1d2e3f4a5b',
    title: 'Fileira J',
    synopsis:
      'Dois desconhecidos disputam o mesmo assento em todas as sessões de um festival de cinema.',
    durationMinutes: 97,
    rating: 'L',
  },
];

export interface SeedSession {
  id: string;
  movieId: string;
  room: string;
  startsAt: string;
  priceCents: number;
}

export const SESSIONS: readonly SeedSession[] = [
  {
    id: 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601',
    movieId: '3f6c1d2e-7a4b-4c8d-9e1f-2a3b4c5d6e7f',
    room: 'Sala 1',
    startsAt: '2026-12-18T22:00:00.000Z',
    priceCents: 3200,
  },
  {
    id: 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f602',
    movieId: '3f6c1d2e-7a4b-4c8d-9e1f-2a3b4c5d6e7f',
    room: 'Sala 2',
    startsAt: '2026-12-19T23:30:00.000Z',
    priceCents: 3600,
  },
  {
    id: 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603',
    movieId: '8b2e4f6a-1c3d-4e5f-a7b9-0c1d2e3f4a5b',
    room: 'Sala 1',
    startsAt: '2026-12-20T21:00:00.000Z',
    priceCents: 2800,
  },
];
