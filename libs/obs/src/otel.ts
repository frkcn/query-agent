import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { NodeSDK } from '@opentelemetry/sdk-node'

/**
 * Starts OpenTelemetry for one service when OTEL_EXPORTER_OTLP_ENDPOINT is set (Jaeger in
 * compose). Auto-instruments http/undici (fetch), express, pg, ioredis and pino, so logs carry
 * trace_id. Call it from each app's instrument.ts, loaded with --import before anything else.
 */
export function startTracing(serviceName: string): void {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return
  const sdk = new NodeSDK({
    serviceName,
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
        '@opentelemetry/instrumentation-dns': { enabled: false },
        '@opentelemetry/instrumentation-net': { enabled: false },
      }),
    ],
  })
  sdk.start()
  process.once('SIGTERM', () => void sdk.shutdown())
}
