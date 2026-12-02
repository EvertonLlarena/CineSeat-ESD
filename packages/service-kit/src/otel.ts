/**
 * Tracing bootstrap, loaded before the service with `node --import @cineseat/service-kit/otel`
 * (the Dockerfile does it). It does nothing unless OTEL_EXPORTER_OTLP_ENDPOINT is set, so tests
 * and environments without a collector run exactly as before.
 *
 * With an endpoint, it registers the ESM hook that lets the instrumentations patch modules
 * as they are imported, then starts the tracer provider.
 */
import { register } from 'node:module';

if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
  const { startTracing } = await import('./tracing.js');
  startTracing(process.env.OTEL_SERVICE_NAME ?? process.env.SERVICE ?? 'cineseat');
}
