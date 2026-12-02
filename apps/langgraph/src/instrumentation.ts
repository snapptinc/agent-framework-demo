/**
 * OpenTelemetry preload, loaded with `node --import` before the app (see the
 * Dockerfile CMD and the `dev` script). It does nothing unless
 * OTEL_EXPORTER_OTLP_ENDPOINT is set, so tests and OTEL-off deploys load no SDK.
 *
 * Only node: builtins are imported statically. Everything else loads after the
 * ESM hook is registered, so http, undici, Fastify and pg get patched.
 * LangChain is patched by hand (OpenInference's hook only matches its CommonJS
 * build), and the AWS SDK isn't instrumented: OpenInference's span is the
 * Bedrock call's LLM span.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const HEALTH = new Set(['/api/health', '/healthz']);
const path = (url?: string) => (url ?? '').split('?')[0];

if (
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT &&
  process.env.OTEL_SDK_DISABLED !== 'true'
) {
  // Node 26 deprecates module.register(); use import-in-the-middle's
  // synchronous registerHooks() loader. Resolve it from
  // @opentelemetry/instrumentation so it's the copy the instrumentations use.
  const req = createRequire(import.meta.url);
  const iitm = createRequire(
    req.resolve('@opentelemetry/instrumentation'),
  ).resolve('import-in-the-middle/register-hooks.mjs');
  const hooks = (await import(pathToFileURL(iitm).href)) as {
    register: () => void;
  };
  hooks.register();

  const { NodeSDK } = await import('@opentelemetry/sdk-node');
  const { getNodeAutoInstrumentations } =
    await import('@opentelemetry/auto-instrumentations-node');
  const { FastifyOtelInstrumentation } = await import('@fastify/otel');
  const { LangChainInstrumentation } =
    await import('@arizeai/openinference-instrumentation-langchain');
  const callbackManager = await import('@langchain/core/callbacks/manager');
  const langchain = new LangChainInstrumentation();

  const sdk = new NodeSDK({
    instrumentations: [
      langchain,
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-http': {
          ignoreIncomingRequestHook: (req) => HEALTH.has(path(req.url)),
        },
        // Boot retries and migrations make no root spans. Bound parameter
        // values (guest answers, checkpoint blobs) stay unrecorded:
        // enhancedDatabaseReporting is left at its default (off).
        '@opentelemetry/instrumentation-pg': { requireParentSpan: true },
        '@opentelemetry/instrumentation-aws-sdk': { enabled: false },
      }),
      new FastifyOtelInstrumentation({
        registerOnInitialization: true,
        ignorePaths: (opts) => HEALTH.has(path(opts.url)),
      }),
    ],
  });
  sdk.start();
  langchain.manuallyInstrument(callbackManager);
  // No signal listener here: the app owns shutdown and calls flushTelemetry()
  // last (see telemetry.ts).
  (globalThis as Record<symbol, unknown>)[
    Symbol.for('travel-agent.otel.shutdown')
  ] = () => sdk.shutdown();
}
