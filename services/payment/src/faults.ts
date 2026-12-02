import { z } from 'zod';

/** Failures the simulated provider injects, to exercise the SAGA and the Circuit Breaker. */
export const Faults = z.object({
  declineRate: z.number().min(0).max(1),
  errorRate: z.number().min(0).max(1),
  latencyMs: z.number().int().min(0).max(30_000),
});

export type Faults = z.infer<typeof Faults>;

export const NO_FAULTS: Faults = { declineRate: 0, errorRate: 0, latencyMs: 0 };

export function faultsFromEnv(env: NodeJS.ProcessEnv): Faults {
  return Faults.parse({
    declineRate: Number(env.PAYMENT_DECLINE_RATE ?? 0),
    errorRate: Number(env.PAYMENT_ERROR_RATE ?? 0),
    latencyMs: Number(env.PAYMENT_LATENCY_MS ?? 0),
  });
}
