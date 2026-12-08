import { useEffect, useMemo, useState } from 'react';
import { api, dayKey, dayLabel, money, timeLabel, type Movie, type Session } from '../api';
import { Poster, Rating } from '../Poster';
import { onLinkClick } from '../router';

export function MoviePage({ movieId }: { movieId: string }) {
  const [movie, setMovie] = useState<Movie | null>();
  const [error, setError] = useState<string>();
  const [day, setDay] = useState<string>();

  useEffect(() => {
    api<{ movies: Movie[] }>('/api/catalog/movies').then(
      ({ data }) => setMovie(data.movies.find((m) => m.id === movieId) ?? null),
      (e: Error) => setError(e.message),
    );
  }, [movieId]);

  // Sessions by day, then by room, in time order.
  const days = useMemo(() => {
    const byDay = new Map<string, Session[]>();
    for (const session of [...(movie?.sessions ?? [])].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
      const key = dayKey(session.startsAt);
      byDay.set(key, [...(byDay.get(key) ?? []), session]);
    }
    return [...byDay.entries()];
  }, [movie]);

  const selectedDay = day ?? days[0]?.[0];
  const sessions = days.find(([key]) => key === selectedDay)?.[1] ?? [];
  const rooms = [...new Set(sessions.map((s) => s.room))];

  if (movie === null) {
    return (
      <section className="page">
        <h1>Filme não encontrado</h1>
        <p><a href="/" onClick={onLinkClick('/')}>Ver os filmes em cartaz</a></p>
      </section>
    );
  }

  return (
    <>
      <section className="movie-banner">
        <div className="movie-banner-inner">
          <a className="back" href="/" onClick={onLinkClick('/')}>← Filmes</a>
          {error && <p className="alert alert-error" role="alert">{error}</p>}
          {movie && (
            <div className="movie-info">
              <Poster movie={movie} />
              <div>
                <h1>{movie.title}</h1>
                <p className="hero-meta"><Rating value={movie.rating} /> {movie.durationMinutes} min</p>
                <p className="hero-synopsis">{movie.synopsis}</p>
              </div>
            </div>
          )}
        </div>
      </section>

      {movie && (
        <section className="page" aria-labelledby="sessions-title">
          <h2 id="sessions-title" className="section-title">Sessões</h2>
          {days.length === 0 ? (
            <p className="muted">Nenhuma sessão disponível para este filme.</p>
          ) : (
            <>
              <div className="day-tabs" role="tablist" aria-label="Dia da sessão">
                {days.map(([key, list]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={key === selectedDay}
                    className="day-tab"
                    onClick={() => setDay(key)}
                  >
                    {dayLabel(list[0]!.startsAt)}
                  </button>
                ))}
              </div>
              <div className="rooms" role="tabpanel">
                {rooms.map((room) => (
                  <div className="card room-sessions" key={room}>
                    <h3>{room}</h3>
                    <ul className="time-chips" aria-label={`Horários na ${room}`}>
                      {sessions.filter((s) => s.room === room).map((session) => (
                        <li key={session.id}>
                          <a className="time-chip" href={`/sessions/${session.id}`} onClick={onLinkClick(`/sessions/${session.id}`)}>
                            <strong>{timeLabel(session.startsAt)}</strong>
                            <span>{money(session.priceCents)}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
