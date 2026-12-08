import { useEffect, useRef, useState } from 'react';
import { api, money, sessionDate, ticketCode, type ApiError, type Reservation, type Session } from '../api';
import { Poster } from '../Poster';
import { loginPath, navigate, onLinkClick } from '../router';
import { SeatGrid } from '../SeatGrid';
import { formatRemaining, useCountdown } from '../useCountdown';
import { useLiveSeatMap } from '../useLiveSeatMap';

const MAX_SEATS = 4;

interface SessionDetails extends Session {
  movie: { id: string; title: string; durationMinutes: number; rating: string };
}

type Notice = { kind: 'error' | 'info' | 'success'; text: string };

// Seats picked before signing in survive the trip to the login page.
const pickedKey = (sessionId: string) => `cineseat.picked.${sessionId}`;
function readPicked(sessionId: string): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(pickedKey(sessionId)) ?? '[]') as string[];
  } catch {
    return [];
  }
}
function writePicked(sessionId: string, seats: string[]): void {
  try {
    if (seats.length) sessionStorage.setItem(pickedKey(sessionId), JSON.stringify(seats));
    else sessionStorage.removeItem(pickedKey(sessionId));
  } catch {
    // Storage blocked: the selection just does not survive a reload.
  }
}

export function SessionPage({ sessionId, signedIn }: { sessionId: string; signedIn: boolean }) {
  const { map, error: mapError, mode } = useLiveSeatMap(sessionId);
  const [session, setSession] = useState<SessionDetails>();
  const [selected, setSelected] = useState<string[]>(() => readPicked(sessionId));
  const [reservation, setReservation] = useState<Reservation>();
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const [retryIn, setRetryIn] = useState(0);
  // One key per attempt: a double click or a network retry reuses it, so it never books twice.
  const attemptKey = useRef<string>(crypto.randomUUID());
  const remaining = useCountdown(reservation?.status === 'HELD' ? reservation.expiresAt : undefined);

  useEffect(() => {
    api<SessionDetails>(`/api/catalog/sessions/${sessionId}`).then(({ data }) => setSession(data), () => undefined);
  }, [sessionId]);

  useEffect(() => writePicked(sessionId, reservation ? [] : selected), [sessionId, selected, reservation]);

  // A seat taken by someone else while selected is dropped from the selection.
  useEffect(() => {
    if (!map || reservation) return;
    const available = new Set(map.rows.flatMap((r) => r.seats).filter((s) => s.status === 'AVAILABLE').map((s) => s.id));
    setSelected((current) => {
      const kept = current.filter((id) => available.has(id));
      if (kept.length < current.length) {
        setNotice({ kind: 'info', text: 'Alguém acabou de escolher um dos seus assentos. Ele saiu da sua seleção.' });
      }
      return kept.length === current.length ? current : kept;
    });
  }, [map, reservation]);

  useEffect(() => {
    if (reservation?.status === 'HELD' && remaining <= 0) {
      setReservation({ ...reservation, status: 'RELEASED', releaseReason: 'expired' });
      setNotice({ kind: 'error', text: 'O tempo para pagar acabou e os assentos foram liberados.' });
    }
  }, [remaining, reservation]);

  // A cancelled reservation goes back to picking seats; the notice explains what happened.
  useEffect(() => {
    if (reservation?.status !== 'RELEASED') return;
    setReservation(undefined);
    setSelected([]);
    attemptKey.current = crypto.randomUUID();
  }, [reservation]);

  // While a payment is being settled, check its outcome every two seconds.
  useEffect(() => {
    if (reservation?.status !== 'PAYMENT_PENDING') return;
    const timer = setInterval(async () => {
      const { data } = await api<Reservation>(`/api/reservations/${reservation.id}`).catch(() => ({ data: reservation }));
      if (data.status !== 'PAYMENT_PENDING') {
        setReservation(data);
        setNotice(outcomeNotice(data));
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [reservation]);

  useEffect(() => {
    if (retryIn <= 0) return;
    const timer = setTimeout(() => setRetryIn((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [retryIn]);

  function toggle(seatId: string) {
    setNotice(undefined);
    setSelected((current) => (current.includes(seatId) ? current.filter((id) => id !== seatId) : [...current, seatId]));
  }

  async function hold() {
    if (!signedIn) {
      navigate(loginPath(`/sessions/${sessionId}`));
      return;
    }
    setBusy(true);
    setNotice(undefined);
    try {
      const { data } = await api<Reservation>('/api/reservations', {
        method: 'POST',
        idempotencyKey: attemptKey.current,
        body: JSON.stringify({ sessionId, seatIds: selected }),
      });
      setReservation(data);
    } catch (e) {
      const error = e as ApiError;
      setNotice({ kind: 'error', text: error.message });
      if (error.code === 'seat_unavailable') setSelected((current) => current.filter((id) => id !== error.body.seatId));
      attemptKey.current = crypto.randomUUID(); // a different selection is a new request
    } finally {
      setBusy(false);
    }
  }

  async function pay() {
    if (!reservation) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const { status, data } = await api<Reservation & { reservation?: Reservation }>(`/api/reservations/${reservation.id}/pay`, { method: 'POST' });
      const next = status === 402 ? data.reservation! : data;
      setReservation(next);
      setNotice(status === 202 ? undefined : outcomeNotice(next));
    } catch (e) {
      const error = e as ApiError;
      if (error.status === 503) setRetryIn(error.retryAfterSeconds ?? 15);
      if (error.status === 409 && error.body.reservation) setReservation(error.body.reservation as Reservation);
      setNotice({ kind: 'error', text: error.message });
    } finally {
      setBusy(false);
    }
  }

  const price = session?.priceCents ?? 0;
  const locked = Boolean(reservation);
  const step = !reservation ? 1 : reservation.status === 'CONFIRMED' ? 3 : 2;
  const seats = reservation ? reservation.seatIds : [...selected].sort();

  return (
    <section className="page session-page">
      <a className="back" href={session ? `/filmes/${session.movie.id}` : '/'} onClick={onLinkClick(session ? `/filmes/${session.movie.id}` : '/')}>
        ← {session ? 'Outras sessões' : 'Filmes'}
      </a>

      <ol className="steps" aria-label="Etapas da compra">
        {['Assentos', 'Pagamento', 'Ingresso'].map((label, i) => (
          <li key={label} className={i + 1 === step ? 'step-current' : i + 1 < step ? 'step-done' : undefined} aria-current={i + 1 === step ? 'step' : undefined}>
            <span className="step-number">{i + 1}</span> {label}
          </li>
        ))}
      </ol>

      <div className="session-layout">
        <div className="card seat-card">
          <div className="seat-card-head">
            <h1>{step === 1 ? 'Escolha seus assentos' : step === 2 ? 'Pagamento' : 'Compra confirmada'}</h1>
            <p className={`live live-${mode}`} aria-live="polite">
              <span className="dot" aria-hidden="true" />
              {mode === 'live' ? 'Mapa atualizado em tempo real' : mode === 'polling' ? 'Reconectando…' : 'Conectando…'}
            </p>
          </div>
          {mapError && <p className="alert alert-error" role="alert">{mapError}</p>}
          {map ? (
            <SeatGrid map={map} selected={seats} max={MAX_SEATS} disabled={locked || busy} onToggle={toggle} />
          ) : (
            !mapError && <p className="muted" aria-live="polite">Carregando a sala…</p>
          )}
        </div>

        <aside className="card summary" aria-label="Resumo do pedido">
          {session && (
            <div className="summary-movie">
              <Poster movie={session.movie} size="sm" />
              <div>
                <p className="summary-title">{session.movie.title}</p>
                <p className="muted">{sessionDate(session.startsAt)}</p>
                <p className="muted">{session.room}</p>
              </div>
            </div>
          )}

          {reservation?.status === 'CONFIRMED' ? (
            <div className="ticket" aria-label="Seu ingresso">
              <p className="ticket-label">Código do ingresso</p>
              <p className="ticket-code">{ticketCode(reservation.id)}</p>
              <p className="ticket-label">Assentos</p>
              <p className="seats-picked">{reservation.seatIds.join(', ')}</p>
              <p className="muted">Enviamos os ingressos para o seu e-mail. Apresente o código na entrada da sala.</p>
              <a className="button" href="/reservations" onClick={onLinkClick('/reservations')}>Ver meus ingressos</a>
            </div>
          ) : (
            <>
              <dl className="summary-lines">
                <div><dt>Assentos</dt><dd className="seats-picked">{seats.length ? seats.join(', ') : '—'}</dd></div>
                {seats.length > 0 && <div><dt>Ingressos × {seats.length}</dt><dd>{money(price)} cada</dd></div>}
                <div className="summary-total"><dt>Total</dt><dd>{money(reservation?.amountCents ?? price * seats.length)}</dd></div>
              </dl>

              {!reservation && (
                <>
                  <p className="muted">Até {MAX_SEATS} assentos por compra.</p>
                  <button className="button" type="button" disabled={!selected.length || busy} onClick={hold}>
                    {busy ? 'Reservando…' : signedIn ? 'Continuar' : 'Entrar para continuar'}
                  </button>
                </>
              )}

              {reservation?.status === 'HELD' && (
                <>
                  <div className={`countdown${remaining < 60_000 ? ' countdown-urgent' : ''}`}>
                    <span>Seus assentos estão guardados por</span>
                    <strong role="timer" aria-label={`Tempo restante: ${formatRemaining(remaining)}`}>{formatRemaining(remaining)}</strong>
                  </div>
                  <button className="button" type="button" disabled={busy || retryIn > 0} onClick={pay}>
                    {busy ? 'Processando…' : retryIn > 0 ? `Tentar de novo em ${retryIn} s` : `Pagar ${money(reservation.amountCents)}`}
                  </button>
                </>
              )}

              {reservation?.status === 'PAYMENT_PENDING' && (
                <div className="pending">
                  <span className="spinner" aria-hidden="true" />
                  <p><strong>Confirmando o pagamento…</strong></p>
                  <p className="muted">Pode levar alguns segundos. Seus assentos continuam guardados.</p>
                </div>
              )}

            </>
          )}

          {notice && (
            <p className={`alert alert-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>{notice.text}</p>
          )}
        </aside>
      </div>
    </section>
  );
}

function outcomeNotice(reservation: Reservation): Notice {
  if (reservation.status === 'CONFIRMED') return { kind: 'success', text: 'Pagamento aprovado. Bom filme!' };
  const reasons: Record<string, string> = {
    payment_declined: 'Pagamento recusado. Os assentos foram liberados e nada foi cobrado.',
    payment_voided: 'Não conseguimos confirmar o pagamento, então ele foi cancelado e, se houve cobrança, ela foi estornada. Os assentos foram liberados.',
    expired: 'O tempo para pagar acabou e os assentos foram liberados.',
  };
  return { kind: 'error', text: reasons[reservation.releaseReason ?? ''] ?? 'A reserva foi cancelada.' };
}
