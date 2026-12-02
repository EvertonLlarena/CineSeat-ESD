/** Thin client for the gateway API. Every call shares the same origin as the page. */

const TOKEN_KEY = 'cineseat.token';

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'customer' | 'admin';
  expiresAt: number;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Private mode or blocked storage: the session lasts only while the page is open.
  }
  memoryToken = token;
}

let memoryToken = readToken();

/** Reads the claims of our own token; the server, not the browser, verifies it. */
export function currentUser(): User | null {
  if (!memoryToken) return null;
  try {
    const payload = JSON.parse(atob(memoryToken.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')));
    const user: User = { id: payload.sub, email: payload.email, name: payload.name, role: payload.role, expiresAt: payload.exp * 1000 };
    return user.expiresAt > Date.now() ? user : null;
  } catch {
    return null;
  }
}

export async function api<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<{ status: number; data: T }> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('content-type', 'application/json');
  if (memoryToken) headers.set('authorization', `Bearer ${memoryToken}`);
  if (init.idempotencyKey) headers.set('idempotency-key', init.idempotencyKey);

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, 'network_error', 'Sem conexão com o servidor. Verifique sua rede e tente de novo.');
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.status === 401 && memoryToken) saveToken(null);
  if (!response.ok && response.status !== 202 && response.status !== 402) {
    const retryAfter = Number(response.headers.get('retry-after')) || undefined;
    throw new ApiError(response.status, String(data.error ?? 'error'), messageFor(response.status, data), data, retryAfter);
  }
  return { status: response.status, data: data as T };
}

function messageFor(status: number, data: Record<string, unknown>): string {
  switch (data.error) {
    case 'seat_unavailable':
      return `O assento ${String(data.seatId)} acabou de ser reservado por outra pessoa.`;
    case 'invalid_credentials':
      return 'E-mail ou senha incorretos.';
    case 'email_taken':
      return 'Este e-mail já está cadastrado.';
    case 'reservation_expired':
      return 'O prazo da reserva terminou e os assentos foram liberados.';
    case 'payment_unavailable':
      return 'Os pagamentos estão indisponíveis no momento. Seus assentos continuam reservados.';
    case 'invalid_request':
      return 'Confira os dados informados.';
  }
  if (status === 429) return 'Muitas requisições em pouco tempo. Aguarde um instante.';
  if (status === 401) return 'Sua sessão expirou. Entre novamente.';
  return 'Algo deu errado. Tente de novo em instantes.';
}

// --- Domain types, as the gateway returns them ---

export interface Session {
  id: string;
  room: string;
  startsAt: string;
  priceCents: number;
}

export interface Movie {
  id: string;
  title: string;
  synopsis: string;
  durationMinutes: number;
  rating: string;
  sessions: Session[];
}

export type SeatStatus = 'AVAILABLE' | 'HELD' | 'SOLD';

export interface SeatMap {
  sessionId: string;
  rows: { label: string; seats: { id: string; number: number; status: SeatStatus }[] }[];
  counts: Record<SeatStatus, number>;
}

export type ReservationStatus = 'HELD' | 'PAYMENT_PENDING' | 'CONFIRMED' | 'RELEASED';

export interface Reservation {
  id: string;
  sessionId: string;
  seatIds: string[];
  amountCents: number;
  status: ReservationStatus;
  releaseReason: string | null;
  expiresAt: string;
  createdAt: string;
}

export const money = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const sessionDate = (iso: string) => {
  const text = new Date(iso).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  return text.charAt(0).toUpperCase() + text.slice(1);
};
