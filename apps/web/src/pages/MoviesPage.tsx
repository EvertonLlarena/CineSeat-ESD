import { useEffect, useState } from 'react';
import { api, money, sessionDate, type Movie } from '../api';
import { onLinkClick } from '../router';

export function MoviesPage() {
  const [movies, setMovies] = useState<Movie[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<{ movies: Movie[] }>('/api/catalog/movies').then(
      ({ data }) => setMovies(data.movies),
      (e: Error) => setError(e.message),
    );
  }, []);

  return (
    <section>
      <p className="eyebrow">Em cartaz</p>
      <h1>Escolha uma sessão</h1>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {!movies && !error && <p className="muted" aria-live="polite">Carregando filmes…</p>}
      <div className="movies">
        {movies?.map((movie) => (
          <article className="card movie" key={movie.id}>
            <div className="movie-head">
              <h2>{movie.title}</h2>
              <span className="rating" aria-label={`Classificação ${movie.rating === 'L' ? 'livre' : `${movie.rating} anos`}`}>{movie.rating}</span>
            </div>
            <p className="muted">{movie.synopsis}</p>
            <p className="meta">{movie.durationMinutes} min</p>
            <ul className="sessions" aria-label={`Sessões de ${movie.title}`}>
              {movie.sessions.map((session) => (
                <li key={session.id}>
                  <a className="session" href={`/sessions/${session.id}`} onClick={onLinkClick(`/sessions/${session.id}`)}>
                    <span className="session-time">{sessionDate(session.startsAt)}</span>
                    <span className="muted">{session.room} · {money(session.priceCents)}</span>
                  </a>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}
