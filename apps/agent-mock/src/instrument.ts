// Loaded with --import before main.ts: hooks ESM imports for OpenTelemetry, then starts it.
import { register } from 'node:module'
import { startTracing } from '@qa/obs/otel'

register('@opentelemetry/instrumentation/hook.mjs', import.meta.url)
startTracing('agent-mock')
