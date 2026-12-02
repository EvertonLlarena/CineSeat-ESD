import CircuitBreaker from 'opossum';
import { Counter, Gauge, type Registry } from '@cineseat/service-kit';

export type PaymentStatus = 'APPROVED' | 'DECLINED' | 'VOIDED' | 'REFUNDED';

export type ChargeResult =
  | { outcome: 'approved' }
  | { outcome: 'declined' }
  /** Timeout or error: the charge may or may not have happened (ADR-002). */
  | { outcome: 'unknown'; error: string }
  /** The breaker refused the call, so no charge was attempted. */
  | { outcome: 'circuit_open' };

/** What the reservation SAGA needs from the payment provider. */
export type CircuitState = 'closed' | 'open' | 'halfOpen';

export interface PaymentPort {
  readonly circuitOpen: boolean;
  readonly circuitState: CircuitState;
  /** Seconds until the breaker tries again, for Retry-After. */
  readonly retryAfterSeconds: number;
  charge(reservationId: string, amountCents: number): Promise<ChargeResult>;
  /** Throws when the provider cannot be reached. */
  lookup(reservationId: string): Promise<PaymentStatus | 'NOT_FOUND'>;
  /** Throws when the provider cannot be reached. */
  void(reservationId: string): Promise<PaymentStatus>;
}

export interface PaymentClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  errorThresholdPercentage?: number;
  resetTimeoutMs?: number;
  rollingWindowMs?: number;
  volumeThreshold?: number;
  registry?: Registry;
}

const BREAKER_STATE = { closed: 0, halfOpen: 1, open: 2 } as const;

/** HTTP client for the payment service, with a timeout and a Circuit Breaker on charges (ADR-003). */
export class PaymentClient implements PaymentPort {
  private readonly breaker: CircuitBreaker<[string, number], 'approved' | 'declined'>;
  private readonly timeoutMs: number;
  private readonly resetTimeoutMs: number;
  private readonly calls?: Counter;

  constructor(private readonly options: PaymentClientOptions) {
    this.timeoutMs = options.timeoutMs ?? 2000;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 15_000;
    this.breaker = new CircuitBreaker((id: string, amount: number) => this.postCharge(id, amount), {
      timeout: false, // the fetch below has its own timeout
      errorThresholdPercentage: options.errorThresholdPercentage ?? 50,
      resetTimeout: this.resetTimeoutMs,
      rollingCountTimeout: options.rollingWindowMs ?? 10_000,
      volumeThreshold: options.volumeThreshold ?? 10,
    });

    if (options.registry) {
      const breaker = this.breaker;
      new Gauge({
        name: 'circuit_breaker_state',
        help: 'Payment circuit breaker: 0 closed, 1 half-open, 2 open',
        labelNames: ['target'],
        registers: [options.registry],
        collect() {
          this.set({ target: 'payment' }, BREAKER_STATE[stateOf(breaker)]);
        },
      });
      this.calls = new Counter({
        name: 'payment_calls_total',
        help: 'Charge calls to the payment service by outcome',
        labelNames: ['outcome'],
        registers: [options.registry],
      });
    }
  }

  get circuitOpen(): boolean {
    return this.breaker.opened;
  }

  get circuitState(): CircuitState {
    return stateOf(this.breaker);
  }

  get retryAfterSeconds(): number {
    return Math.ceil(this.resetTimeoutMs / 1000);
  }

  async charge(reservationId: string, amountCents: number): Promise<ChargeResult> {
    const result = await this.breaker.fire(reservationId, amountCents).then(
      (outcome): ChargeResult => ({ outcome }),
      (error: unknown): ChargeResult =>
        (error as { code?: string }).code === 'EOPENBREAKER'
          ? { outcome: 'circuit_open' }
          : { outcome: 'unknown', error: error instanceof Error ? error.message : String(error) },
    );
    this.calls?.inc({ outcome: result.outcome });
    return result;
  }

  async lookup(reservationId: string): Promise<PaymentStatus | 'NOT_FOUND'> {
    const response = await this.request(`/payments/${reservationId}`);
    if (response.status === 404) return 'NOT_FOUND';
    if (!response.ok) throw new Error(`payment lookup answered ${response.status}`);
    return ((await response.json()) as { status: PaymentStatus }).status;
  }

  async void(reservationId: string): Promise<PaymentStatus> {
    const response = await this.request(`/payments/${reservationId}/void`, { method: 'POST' });
    if (!response.ok) throw new Error(`payment void answered ${response.status}`);
    return ((await response.json()) as { status: PaymentStatus }).status;
  }

  private async postCharge(reservationId: string, amountCents: number): Promise<'approved' | 'declined'> {
    const response = await this.request('/payments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ reservationId, amountCents }),
    });
    if (response.status === 409) return 'declined'; // voided before this charge arrived
    if (!response.ok) throw new Error(`payment service answered ${response.status}`);
    const { status } = (await response.json()) as { status: PaymentStatus };
    return status === 'APPROVED' ? 'approved' : 'declined';
  }

  private request(path: string, init: RequestInit = {}): Promise<Response> {
    return fetch(`${this.options.baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
  }
}

function stateOf(breaker: { opened: boolean; halfOpen: boolean }): CircuitState {
  return breaker.opened ? 'open' : breaker.halfOpen ? 'halfOpen' : 'closed';
}
