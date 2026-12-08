import { useEffect, useState } from 'react';
import { api, money, sessionDate, ticketCode, type Movie, type Reservation, type Session } from '../api';
import { Poster } from '../Poster';
import { onLinkClick } from '../router';

const STATUS: Record<Reservation['status'], { label: string; tone: string }> = {
  HELD: { label: 'Aguardando pagamento', tone: 'warn' },
  PAYMENT_PENDING: { label: 'Confirmando pagamento', tone: 'warn' },
  CONFIRMED: { label: 'Confirmado', tone: 'ok' },
  RELEASED: { label: 'Cancelado', tone: 'off' },
};

type Showing = { movie: Movie; session: Session };

export function ReservationsPage() {
  const [reservations, setReservations] = useState<Reservation[]>();
  const [showings, setShowings] = useState<Map<string, Showing>>(new Map());
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<{ reservations: Reservation[] }>('/api/reservations').then(
      ({ data }) => setReservations(data.reservations),
      (e: Error) => setError(e.message),
    );
    // The movie and the session of each ticket come from the catalog.
    api<{ movies: Movie[] }>('/api/catalog/movies').then(
      ({ data }) => setShowings(new Map(data.movies.flatMap((movie) => movie.sessions.map((session) => [session.id, { movie, session }] as const)))),
      () => undefined,
    );
  }, []);

  return (
    <section className="page">
      <h1>Meus ingressos</h1>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {!reservations && !error && <p className="muted" aria-live="polite">Carregando…</p>}
      {reservations?.length === 0 && (
        <div className="card empty">
          <p>Você ainda não comprou ingressos.</p>
          <a className="button button-wide" href="/" onClick={onLinkClick('/')}>Ver filmes em cartaz</a>
        </div>
      )}
      <ul className="tickets">
        {reservations?.map((r) => {
          const showing = showings.get(r.sessionId);
          const status = STATUS[r.status];
          return (
            <li className={`card ticket-row ticket-${status.tone}`} key={r.id}>
              {showing && <Poster movie={showing.movie} size="sm" />}
              <div className="ticket-row-info">
                <p className="summary-title">{showing?.movie.title ?? 'Sessão'}</p>
                {showing && <p className="muted">{sessionDate(showing.session.startsAt)} · {showing.session.room}</p>}
                <p>Assentos <strong className="seats-picked">{r.seatIds.join(', ')}</strong> · {money(r.amountCents)}</p>
                {r.status === 'CONFIRMED' && <p className="muted">Código <strong className="ticket-code-inline">{ticketCode(r.id)}</strong></p>}
              </div>
              <div className="ticket-row-side">
                <span className={`badge badge-${status.tone}`}>{status.label}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
