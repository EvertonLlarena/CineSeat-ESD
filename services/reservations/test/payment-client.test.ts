import Fastify, { type FastifyInstance } from 'fastify';
import { Registry } from '@cineseat/service-kit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PaymentClient } from '../src/payment-client.js';

const RESERVATION = '5b1d7c2e-9f3a-4e6b-8c1d-2e3f4a5b6c7d';
let server: FastifyInstance;
let baseUrl: string;
let behaviour: { status: number; body?: object; delayMs?: number };

beforeEach(async () => {
  behaviour = { status: 201, body: { status: 'APPROVED' } };
  server = Fastify();
  server.post('/payments', async (_request, reply) => {
    if (behaviour.delayMs) await new Promise((resolve) => setTimeout(resolve, behaviour.delayMs));
    return reply.code(behaviour.status).send(behaviour.body ?? {});
  });
  server.get('/payments/:id', async (_request, reply) => reply.code(behaviour.status).send(behaviour.body ?? {}));
  server.post('/payments/:id/void', async () => ({ status: 'VOIDED' }));
  baseUrl = await server.listen({ port: 0, host: '127.0.0.1' });
});

afterEach(() => server.close());

// 1 s leaves room for the file's first request (new connection, cold code) while every test
// file runs in parallel; 200 ms used to make it time out now and then. The timeout test sets its own.
const client = (options: Partial<ConstructorParameters<typeof PaymentClient>[0]> = {}) =>
  new PaymentClient({ baseUrl, timeoutMs: 1000, volumeThreshold: 4, resetTimeoutMs: 300, ...options });

describe('PaymentClient', () => {
  it('maps approvals and declines', async () => {
    const payments = client();
    expect(await payments.charge(RESERVATION, 100)).toEqual({ outcome: 'approved' });
    behaviour = { status: 201, body: { status: 'DECLINED' } };
    expect(await payments.charge(RESERVATION, 100)).toEqual({ outcome: 'declined' });
  });

  it('treats a charge refused after a void as declined', async () => {
    behaviour = { status: 409, body: { error: 'payment_voided' } };
    expect(await client().charge(RESERVATION, 100)).toEqual({ outcome: 'declined' });
  });

  it('reports a timeout as unknown, since the charge may have happened', async () => {
    behaviour = { status: 201, body: { status: 'APPROVED' }, delayMs: 500 };
    const result = await client({ timeoutMs: 200 }).charge(RESERVATION, 100);
    expect(result.outcome).toBe('unknown');
  });

  it('opens after repeated failures, then fails fast without calling the service', async () => {
    behaviour = { status: 500 };
    const payments = client();
    expect(payments.circuitState).toBe('closed');
    for (let i = 0; i < 4; i += 1) expect((await payments.charge(RESERVATION, 100)).outcome).toBe('unknown');
    expect(payments.circuitOpen).toBe(true);
    expect(payments.circuitState).toBe('open');

    behaviour = { status: 201, body: { status: 'APPROVED' } };
    const started = performance.now();
    expect(await payments.charge(RESERVATION, 100)).toEqual({ outcome: 'circuit_open' });
    expect(performance.now() - started).toBeLessThan(50);
  });

  it('closes again after a successful trial in half-open state', async () => {
    behaviour = { status: 500 };
    const payments = client();
    for (let i = 0; i < 4; i += 1) await payments.charge(RESERVATION, 100);
    expect(payments.circuitOpen).toBe(true);

    behaviour = { status: 201, body: { status: 'APPROVED' } };
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(payments.circuitState).toBe('halfOpen');
    expect(await payments.charge(RESERVATION, 100)).toEqual({ outcome: 'approved' });
    expect(payments.circuitOpen).toBe(false);
  });

  it('looks up and voids payments', async () => {
    const payments = client();
    behaviour = { status: 404 };
    expect(await payments.lookup(RESERVATION)).toBe('NOT_FOUND');
    behaviour = { status: 200, body: { status: 'APPROVED' } };
    expect(await payments.lookup(RESERVATION)).toBe('APPROVED');
    expect(await payments.void(RESERVATION)).toBe('VOIDED');
  });

  it('exposes the breaker state as a metric', async () => {
    const registry = new Registry();
    const payments = client({ registry });
    behaviour = { status: 500 };
    for (let i = 0; i < 4; i += 1) await payments.charge(RESERVATION, 100);
    const metrics = await registry.metrics();
    expect(metrics).toMatch(/circuit_breaker_state\{target="payment"\} 2/);
    expect(metrics).toMatch(/payment_calls_total\{outcome="unknown"\} 4/);
  });
});
