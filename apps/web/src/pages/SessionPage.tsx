import { useEffect, useRef, useState } from 'react';
import { api, money, sessionDate, type ApiError, type Reservation, type Session } from '../api';
import { onLinkClick } from '../router';
import { SeatGrid } from '../SeatGrid';
import { formatRemaining, useCountdown } from '../useCountdown';
import { useLiveSeatMap } from '../useLiveSeatMap';

const MAX_SEATS = 4;

interface SessionDetails extends Session {
  movie: { title: string; durationMinutes: number; rating: string };
}

type Notice = { kind: 'error' | 'info' | 'success'; text: string };

export function SessionPage({ sessionId }: { sessionId: string }) {
  const { map, error: mapError, mode } = useLiveSeatMap(sessionId);
  const [session, setSession] = useState<SessionDetails>();
  const [selected, setSelected] = useState<string[]>([]);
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

  // A seat taken by someone else while selected is dropped from the selection.
  useEffect(() => {
    if (!map || reservation) return;
    const available = new Set(map.rows.flatMap((r) => r.seats).filter((s) => s.status === 'AVAILABLE').map((s) => s.id));
    setSelected((current) => {
      const kept = current.filter((id) => available.has(id));
      if (kept.length < current.length) {
        setNotice({ kind: 'info', text: 'Um dos assentos que você escolheu acabou de ser reservado por outra pessoa.' });
      }
      return kept.length === current.length ? current : kept;
    });
  }, [map, reservation]);

  useEffect(() => {
    if (reservation?.status === 'HELD' && remaining <= 0) {
      setReservation({ ...reservation, status: 'RELEASED', releaseReason: 'expired' });
      setNotice({ kind: 'error', text: 'O prazo de 5 minutos terminou e os assentos foram liberados.' });
    }
  }, [remaining, reservation]);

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
      setNotice(status === 202 ? { kind: 'info', text: 'Pagamento em processamento. Seus assentos estão garantidos enquanto confirmamos.' } : outcomeNotice(next));
    } catch (e) {
      const error = e as ApiError;
      if (error.status === 503) setRetryIn(error.retryAfterSeconds ?? 15);
      if (error.status === 409 && error.body.reservation) setReservation(error.body.reservation as Reservation);
      setNotice({ kind: 'error', text: error.message });
    } finally {
      setBusy(false);
    }
  }

  function startOver() {
    setReservation(undefined);
    setSelected([]);
    setNotice(undefined);
    attemptKey.current = crypto.randomUUID();
  }

  const price = session?.priceCents ?? 0;
  const locked = Boolean(reservation);

  return (
    <section className="session-page">
      <a className="back" href="/" onClick={onLinkClick('/')}>← Em cartaz</a>
      <div className="session-header">
        <div>
          <p className="eyebrow">{session ? `${session.room} · ${sessionDate(session.startsAt)}` : 'Sessão'}</p>
          <h1>{session?.movie.title ?? 'Carregando…'}</h1>
        </div>
        <p className={`live live-${mode}`} aria-live="polite">
          <span className="dot" aria-hidden="true" />
          {mode === 'live' ? 'Ao vivo' : mode === 'polling' ? 'Atualizando a cada 3 s' : 'Conectando…'}
        </p>
      </div>

      <div className="session-layout">
        <div className="card">
          {mapError && <p className="alert alert-error" role="alert">{mapError}</p>}
          {map ? (
            <SeatGrid
              map={map}
              selected={reservation ? reservation.seatIds : selected}
              max={MAX_SEATS}
              disabled={locked || busy}
              onToggle={toggle}
            />
          ) : (
            !mapError && <p className="muted" aria-live="polite">Carregando o mapa da sala…</p>
          )}
        </div>

        <aside className="card summary" aria-label="Resumo da compra">
          {!reservation && (
            <>
              <h2>Sua seleção</h2>
              <p className="muted">Escolha até {MAX_SEATS} assentos.</p>
              <p className="seats-picked">{selected.length ? [...selected].sort().join(', ') : 'Nenhum assento'}</p>
              <p className="total">{money(price * selected.length)}</p>
              <button className="button" type="button" disabled={!selected.length || busy} onClick={hold}>
                {busy ? 'Reservando…' : 'Reservar por 5 minutos'}
              </button>
            </>
          )}

          {reservation?.status === 'HELD' && (
            <>
              <h2>Assentos reservados</h2>
              <p className="seats-picked">{reservation.seatIds.join(', ')}</p>
              <p className={`countdown${remaining < 60_000 ? ' countdown-urgent' : ''}`} role="timer" aria-label={`Tempo restante: ${formatRemaining(remaining)}`}>
                {formatRemaining(remaining)}
              </p>
              <p className="muted">Pague antes do fim do prazo ou os assentos voltam para a venda.</p>
              <p className="total">{money(reservation.amountCents)}</p>
              <button className="button" type="button" disabled={busy || retryIn > 0} onClick={pay}>
                {busy ? 'Processando…' : retryIn > 0 ? `Tente de novo em ${retryIn} s` : 'Pagar agora'}
              </button>
            </>
          )}

          {reservation?.status === 'PAYMENT_PENDING' && (
            <>
              <h2>Confirmando pagamento</h2>
              <p className="spinner" aria-hidden="true" />
              <p className="muted">Não houve resposta do provedor a tempo. Estamos verificando se a cobrança aconteceu; seus assentos ficam guardados.</p>
            </>
          )}

          {reservation?.status === 'CONFIRMED' && (
            <>
              <h2>Compra confirmada</h2>
              <p className="seats-picked">{reservation.seatIds.join(', ')}</p>
              <p className="muted">Enviamos a confirmação para o seu e-mail.</p>
              <a className="button button-secondary" href="/reservations" onClick={onLinkClick('/reservations')}>Ver minhas reservas</a>
            </>
          )}

          {reservation?.status === 'RELEASED' && (
            <>
              <h2>Reserva encerrada</h2>
              <p className="muted">Os assentos voltaram para a venda e nada foi cobrado.</p>
              <button className="button button-secondary" type="button" onClick={startOver}>Escolher outros assentos</button>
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
    payment_declined: 'O pagamento foi recusado. Os assentos foram liberados.',
    payment_voided: 'Não foi possível confirmar o pagamento; a cobrança foi cancelada e os assentos liberados.',
    expired: 'O prazo terminou e os assentos foram liberados.',
  };
  return { kind: 'error', text: reasons[reservation.releaseReason ?? ''] ?? 'A reserva foi encerrada.' };
}

