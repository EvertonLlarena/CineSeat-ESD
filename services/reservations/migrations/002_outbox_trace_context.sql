-- W3C trace context of the request that wrote the event, so the relay publishes it in the
-- same trace and the whole purchase shows up as one trace in Jaeger. NULL without tracing.
ALTER TABLE outbox ADD COLUMN trace_context jsonb;
