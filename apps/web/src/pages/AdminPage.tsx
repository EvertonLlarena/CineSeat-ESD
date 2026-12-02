import { useCallback, useEffect, useState } from 'react';
import { api, type ApiError } from '../api';

interface PaymentFaults {
  declineRate: number;
  errorRate: number;
  latencyMs: number;
}
interface Status {
  reservations?: { circuit: 'closed' | 'open' | 'halfOpen'; outboxPending: number };
  notifications?: { dlqDepth: number; retrying: number; faults: { failureRate: number } };
  payment?: PaymentFaults;
}

const CIRCUIT = {
  closed: { label: 'Fechado', detail: 'Pagamentos passando normalmente', tone: 'ok' },
  halfOpen: { label: 'Meio-aberto', detail: 'Testando se o pagamento voltou', tone: 'warn' },
  open: { label: 'Aberto', detail: 'Chamadas recusadas na hora, sem esperar', tone: 'bad' },
} as const;

/** Demo panel: watch the system react while injecting failures (only for admins). */
export function AdminPage() {
  const [status, setStatus] = useState<Status>({});
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      const [reservations, notifications, payment] = await Promise.all([
        api<NonNullable<Status['reservations']>>('/api/admin/reservations/status'),
        api<NonNullable<Status['notifications']>>('/api/admin/notifications/status'),
        api<PaymentFaults>('/api/admin/payment/faults'),
      ]);
      setStatus({ reservations: reservations.data, notifications: notifications.data, payment: payment.data });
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

  async function setPayment(change: Partial<PaymentFaults>) {
    const body = { ...(status.payment ?? { declineRate: 0, errorRate: 0, latencyMs: 0 }), ...change };
    await api('/api/admin/payment/faults', { method: 'PUT', body: JSON.stringify(body) });
    await refresh();
  }

  async function setNotifications(failureRate: number) {
    await api('/api/admin/notifications/faults', { method: 'PUT', body: JSON.stringify({ failureRate }) });
    await refresh();
  }

  async function replay() {
    const { data } = await api<{ replayed: number }>('/api/admin/notifications/dlq/replay', { method: 'POST' });
    setMessage(`${data.replayed} mensagem(ns) reenviada(s) para processamento.`);
    await refresh();
  }

  const circuit = CIRCUIT[status.reservations?.circuit ?? 'closed'];
  const payment = status.payment;

  return (
    <section>
      <p className="eyebrow">Demonstração</p>
      <h1>Painel do sistema</h1>
      <p className="muted">Atualiza a cada 2 s. Injete falhas e acompanhe a SAGA compensar e o Circuit Breaker abrir.</p>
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
          <p className="muted">Aguardando publicação no RabbitMQ</p>
        </div>
        <div className="card stat">
          <p className="stat-label">Notificações em retry</p>
          <p className="stat-value">{status.notifications?.retrying ?? '–'}</p>
          <p className="muted">Esperando nova tentativa</p>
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
          <legend>Provedor de pagamento</legend>
          <Slider label="Taxa de recusa" value={payment?.declineRate ?? 0} onCommit={(v) => setPayment({ declineRate: v })} percent />
          <Slider label="Taxa de erro (5xx)" value={payment?.errorRate ?? 0} onCommit={(v) => setPayment({ errorRate: v })} percent />
          <Slider label="Latência" value={payment?.latencyMs ?? 0} max={5000} step={250} unit="ms" onCommit={(v) => setPayment({ latencyMs: v })} />
          <div className="presets">
            <button type="button" className="button button-secondary" onClick={() => setPayment({ errorRate: 1 })}>Derrubar pagamento</button>
            <button type="button" className="button button-secondary" onClick={() => setPayment({ latencyMs: 3000 })}>Pagamento lento</button>
            <button type="button" className="button button-secondary" onClick={() => setPayment({ declineRate: 0, errorRate: 0, latencyMs: 0 })}>Normalizar</button>
          </div>
        </fieldset>
        <fieldset className="card">
          <legend>Envio de e-mails</legend>
          <Slider label="Taxa de falha" value={status.notifications?.faults.failureRate ?? 0} onCommit={setNotifications} percent />
          <p className="muted">Com 100%, cada notificação tenta 3 vezes (5 s, 30 s e 2 min) e vai para a dead-letter queue.</p>
        </fieldset>
      </div>
    </section>
  );
}

function Slider(props: { label: string; value: number; onCommit(value: number): void; percent?: boolean; max?: number; step?: number; unit?: string }) {
  const { label, value, onCommit, percent, max = 1, step = 0.05, unit } = props;
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const shown = percent ? `${Math.round(draft * 100)}%` : `${draft} ${unit ?? ''}`;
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
