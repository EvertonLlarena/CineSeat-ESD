import { useEffect, useState } from 'react';
import { api, dayLabel, money, timeLabel, type Movie } from '../api';
import { Poster, Rating } from '../Poster';
import { onLinkClick } from '../router';

const minPrice = (movie: Movie) => Math.min(...movie.sessions.map((s) => s.priceCents));
const firstSession = (movie: Movie) => [...movie.sessions].sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];

export function MoviesPage() {
  const [movies, setMovies] = useState<Movie[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<{ movies: Movie[] }>('/api/catalog/movies').then(
      ({ data }) => setMovies(data.movies),
      (e: Error) => setError(e.message),
    );
  }, []);

  const featured = movies?.[0];
  const next = featured && firstSession(featured);

  return (
    <>
      {featured && (
        <section className="hero" aria-labelledby="hero-title">
          <div className="hero-inner">
            <Poster movie={featured} size="lg" />
            <div className="hero-text">
              <p className="eyebrow">Em destaque</p>
              <h1 id="hero-title">{featured.title}</h1>
              <p className="hero-meta"><Rating value={featured.rating} /> {featured.durationMinutes} min</p>
              <p className="hero-synopsis">{featured.synopsis}</p>
              {next && <p className="hero-next">Próxima sessão: {dayLabel(next.startsAt)} às {timeLabel(next.startsAt)}</p>}
              <a className="button button-wide" href={`/filmes/${featured.id}`} onClick={onLinkClick(`/filmes/${featured.id}`)}>Comprar ingressos</a>
            </div>
          </div>
        </section>
      )}

      <section className="page" aria-labelledby="now-showing">
        <h2 id="now-showing" className="section-title">Em cartaz</h2>
        {error && <p className="alert alert-error" role="alert">{error}</p>}
        {!movies && !error && <p className="muted" aria-live="polite">Carregando filmes…</p>}
        {movies?.length === 0 && <p className="muted">Nenhum filme em cartaz no momento.</p>}
        <ul className="movie-grid">
          {movies?.map((movie) => (
            <li key={movie.id}>
              <a className="movie-card" href={`/filmes/${movie.id}`} onClick={onLinkClick(`/filmes/${movie.id}`)}>
                <Poster movie={movie} />
                <span className="movie-card-title">{movie.title}</span>
                <span className="movie-card-meta">{movie.durationMinutes} min · a partir de {money(minPrice(movie))}</span>
                <span className="movie-card-cta">Ver sessões</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
