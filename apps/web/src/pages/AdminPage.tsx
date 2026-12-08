import { useCallback, useEffect, useState } from 'react';
import { api, type ApiError } from '../api';

interface PaymentFaults {
  declineRate: number;
  errorRate: number;
  latencyMs: number;
}
interface Canary {
  enabled: boolean;
  weight: number;
}
interface Status {
  reservations?: { circuit: 'closed' | 'open' | 'halfOpen'; outboxPending: number; seatLockStrategy?: string };
  notifications?: { dlqDepth: number; retrying: number; faults: { failureRate: number } };
  payment?: PaymentFaults;
  canary?: Canary;
}

const CIRCUIT = {
  closed: { label: 'Fechado', detail: 'Pagamentos funcionando normalmente.', tone: 'ok' },
  halfOpen: { label: 'Meio-aberto', detail: 'Uma chamada de teste verifica se o pagamento voltou.', tone: 'warn' },
  open: { label: 'Aberto', detail: 'Pagamentos recusados na hora, sem esperar o timeout.', tone: 'bad' },
} as const;

/** Operations panel for the demo: system state every 2 s and fault injection (admins only). */
export function AdminPage() {
  const [status, setStatus] = useState<Status>({});
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      const [reservations, notifications, payment, canary] = await Promise.all([
        api<NonNullable<Status['reservations']>>('/api/admin/reservations/status'),
        api<NonNullable<Status['notifications']>>('/api/admin/notifications/status'),
        api<PaymentFaults>('/api/admin/payment/faults'),
        api<Canary>('/api/admin/canary'),
      ]);
      setStatus({ reservations: reservations.data, notifications: notifications.data, payment: payment.data, canary: canary.data });
      setError(undefined);
    } catch (e) {
      setError((e as ApiError).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh]);

  // Every action reports its own failure instead of failing silently.
  async function run(action: () => Promise<string | void>) {
    try {
      const done = await action();
      if (done) setMessage(done);
      setError(undefined);
    } catch (e) {
      setError((e as ApiError).message);
    }
    await refresh();
  }

  const setPayment = (change: Partial<PaymentFaults>) =>
    run(async () => {
      const body = { ...(status.payment ?? { declineRate: 0, errorRate: 0, latencyMs: 0 }), ...change };
      await api('/api/admin/payment/faults', { method: 'PUT', body: JSON.stringify(body) });
    });

  const setNotifications = (failureRate: number) =>
    run(async () => {
      await api('/api/admin/notifications/faults', { method: 'PUT', body: JSON.stringify({ failureRate }) });
    });

  const setCanary = (weight: number) =>
    run(async () => {
      await api('/api/admin/canary', { method: 'PUT', body: JSON.stringify({ weight }) });
      return `Canary recebendo ${weight}% do tráfego de Reservas.`;
    });

  const replay = () =>
    run(async () => {
      const { data } = await api<{ replayed: number }>('/api/admin/notifications/dlq/replay', { method: 'POST' });
      return data.replayed === 1 ? '1 mensagem voltou para a fila.' : `${data.replayed} mensagens voltaram para a fila.`;
    });

  const circuit = CIRCUIT[status.reservations?.circuit ?? 'closed'];
  const payment = status.payment;

  return (
    <section className="page admin">
      <h1>Operação</h1>
      <p className="muted">Estado do sistema, atualizado a cada 2 segundos, e injeção de falhas para a demonstração.</p>
      {error && <p className="alert alert-error" role="alert">{error}</p>}

      <div className="stats">
        <div className={`card stat stat-${circuit.tone}`}>
          <p className="stat-label">Circuit Breaker do pagamento</p>
          <p className="stat-value">{circuit.label}</p>
          <p className="muted">{circuit.detail}</p>
        </div>
        <div className="card stat">
          <p className="stat-label">Eventos no Outbox</p>
          <p className="stat-value">{status.reservations?.outboxPending ?? '–'}</p>
          <p className="muted">Ainda não publicados no RabbitMQ.</p>
        </div>
        <div className="card stat">
          <p className="stat-label">E-mails em nova tentativa</p>
          <p className="stat-value">{status.notifications?.retrying ?? '–'}</p>
          <p className="muted">Nas filas de retry (5 s, 30 s e 2 min).</p>
        </div>
        <div className={`card stat${(status.notifications?.dlqDepth ?? 0) > 0 ? ' stat-bad' : ''}`}>
          <p className="stat-label">Dead-letter queue</p>
          <p className="stat-value">{status.notifications?.dlqDepth ?? '–'}</p>
          <button type="button" className="button button-secondary" onClick={replay} disabled={!status.notifications?.dlqDepth}>Reprocessar</button>
        </div>
      </div>
      {message && <p className="alert alert-success" role="status">{message}</p>}

      <div className="controls">
        <fieldset className="card">
          <legend>Pagamento</legend>
          <Slider label="Recusas" value={payment?.declineRate ?? 0} onCommit={(v) => setPayment({ declineRate: v })} percent />
          <Slider label="Erros (HTTP 500)" value={payment?.errorRate ?? 0} onCommit={(v) => setPayment({ errorRate: v })} percent />
          <Slider label="Latência" value={payment?.latencyMs ?? 0} max={5000} step={250} unit="ms" onCommit={(v) => setPayment({ latencyMs: v })} />
          <div className="presets">
            <button type="button" className="button button-secondary" onClick={() => setPayment({ errorRate: 1 })}>Derrubar</button>
            <button type="button" className="button button-secondary" onClick={() => setPayment({ latencyMs: 3000 })}>Deixar lento</button>
            <button type="button" className="button button-secondary" onClick={() => setPayment({ declineRate: 0, errorRate: 0, latencyMs: 0 })}>Normalizar</button>
          </div>
          <p className="muted">Com o timeout de 2 s, a latência de 3 s faz toda cobrança expirar.</p>
        </fieldset>
        <div className="controls-side">
          <fieldset className="card">
            <legend>E-mails</legend>
            <Slider label="Falhas no envio" value={status.notifications?.faults.failureRate ?? 0} onCommit={setNotifications} percent />
            <p className="muted">Com 100%, cada e-mail tenta 3 vezes e depois vai para a dead-letter queue.</p>
          </fieldset>
          <fieldset className="card">
            <legend>Canary de Reservas</legend>
            {status.canary?.enabled ? (
              <>
                <Slider label="Tráfego na versão nova" value={status.canary.weight} max={100} step={5} unit="%" onCommit={setCanary} />
                <button type="button" className="button button-secondary" onClick={() => setCanary(0)} disabled={!status.canary.weight}>Voltar tudo para a estável</button>
              </>
            ) : (
              <p className="muted">Desligado. Suba o Compose com o perfil <code>canary</code> para dividir o tráfego.</p>
            )}
          </fieldset>
        </div>
      </div>
    </section>
  );
}

function Slider(props: { label: string; value: number; onCommit(value: number): void; percent?: boolean; max?: number; step?: number; unit?: string }) {
  const { label, value, onCommit, percent, max = 1, step = 0.05, unit } = props;
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const shown = percent ? `${Math.round(draft * 100)}%` : `${draft}${unit === '%' ? '%' : ` ${unit ?? ''}`}`;
  return (
    <label className="slider">
      <span>{label} <strong>{shown}</strong></span>
      <input
        type="range"
        min={0}
        max={max}
        step={step}
        value={draft}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={() => onCommit(draft)}
        onKeyUp={() => onCommit(draft)}
      />
    </label>
  );
}
