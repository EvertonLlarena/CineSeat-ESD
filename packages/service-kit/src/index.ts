import { trace } from '@opentelemetry/api';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export { Counter, Gauge, Histogram, Registry } from 'prom-client';

export * from './db.js';
export * from './migrate.js';
export * from './amqp.js';
export * from './auth.js';

export interface ServiceOptions {
  name: string;
  logger?: boolean;
  /** Version label added to every metric (RELEASE), e.g. "canary". */
  release?: string;
  /** Share of requests answered 500 on purpose (FAULT_ERROR_RATE), to rehearse a bad canary. */
  faultErrorRate?: number;
}

const PROBES = new Set(['/health', '/metrics']);

declare module 'fastify' {
  interface FastifyInstance {
    /** Registry behind /metrics, where services register their own metrics. */
    metrics: Registry;
  }
}

/** Builds a Fastify app with the endpoints and metrics every CineSeat service must expose. */
export function createService({
  name,
  logger = true,
  release = process.env.RELEASE,
  faultErrorRate = Number(process.env.FAULT_ERROR_RATE ?? 0),
}: ServiceOptions): FastifyInstance {
  const app = Fastify({ logger });

  const registry = new Registry();
  registry.setDefaultLabels({ service: name, ...(release ? { release } : {}) });
  collectDefaultMetrics({ register: registry });
  app.decorate('metrics', registry);

  const requestDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status_code'],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.3, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  // Names the HTTP server span after the route ("POST /reservations/:id/pay"), not just the method.
  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url;
    if (route) trace.getActiveSpan()?.updateName(`${request.method} ${route}`).setAttribute('http.route', route);
  });

  app.addHook('onResponse', async (request, reply) => {
    requestDuration.observe(
      {
        method: request.method,
        route: request.routeOptions.url ?? 'unmatched',
        status_code: reply.statusCode,
      },
      reply.elapsedTime / 1000,
    );
  });

  // Health checks and scrapes are spared, so a faulty version stays up and observable.
  if (faultErrorRate > 0) {
    app.addHook('onRequest', async (request, reply) => {
      if (!PROBES.has(request.url.split('?')[0] ?? '') && Math.random() < faultErrorRate) {
        return reply.code(500).send({ error: 'injected_failure' });
      }
    });
  }

  app.get('/health', async () => ({ status: 'ok', service: name, ...(release ? { release } : {}) }));

  app.get('/metrics', async (_request, reply) => {
    reply.header('content-type', registry.contentType);
    return registry.metrics();
  });

  return app;
}

/** Starts listening on PORT and closes the app cleanly on SIGINT and SIGTERM. */
export async function startService(app: FastifyInstance, defaultPort: number): Promise<void> {
  const port = Number(process.env.PORT ?? defaultPort);
  const log: FastifyBaseLogger = app.log;

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      log.info({ signal }, 'shutting down');
      app.close().then(
        () => process.exit(0),
        (error: unknown) => {
          log.error(error);
          process.exit(1);
        },
      );
    });
  }

  await app.listen({ host: '0.0.0.0', port });
}
