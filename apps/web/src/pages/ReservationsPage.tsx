import { useEffect, useState } from 'react';
import { api, money, type Reservation } from '../api';
import { onLinkClick } from '../router';

const STATUS: Record<Reservation['status'], { label: string; tone: string }> = {
  HELD: { label: 'Aguardando pagamento', tone: 'warn' },
  PAYMENT_PENDING: { label: 'Confirmando pagamento', tone: 'warn' },
  CONFIRMED: { label: 'Confirmada', tone: 'ok' },
  RELEASED: { label: 'Cancelada', tone: 'off' },
};

export function ReservationsPage() {
  const [reservations, setReservations] = useState<Reservation[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    api<{ reservations: Reservation[] }>('/api/reservations').then(
      ({ data }) => setReservations(data.reservations),
      (e: Error) => setError(e.message),
    );
  }, []);

  return (
    <section>
      <p className="eyebrow">Histórico</p>
      <h1>Minhas reservas</h1>
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {reservations?.length === 0 && (
        <p className="muted">Você ainda não reservou nada. <a href="/" onClick={onLinkClick('/')}>Ver sessões</a></p>
      )}
      <ul className="reservations">
        {reservations?.map((r) => (
          <li className="card reservation" key={r.id}>
            <div>
              <p className="seats-picked">{r.seatIds.join(', ')}</p>
              <p className="muted">{new Date(r.createdAt).toLocaleString('pt-BR')} · {money(r.amountCents)}</p>
            </div>
            <span className={`badge badge-${STATUS[r.status].tone}`}>{STATUS[r.status].label}</span>
            <a href={`/sessions/${r.sessionId}`} onClick={onLinkClick(`/sessions/${r.sessionId}`)}>Ver sessão</a>
          </li>
        ))}
      </ul>
    </section>
  );
}
