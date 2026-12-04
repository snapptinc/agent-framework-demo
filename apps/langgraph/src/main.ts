import { IntakeClient, KbClient, SearchClient } from './apiClient.js';
import { createCheckpointer } from './checkpointer.js';
import { loadConfig } from './config.js';
import { buildGraph } from './graph.js';
import { buildRetrievedTextGuard } from './guardrail.js';
import { buildModels } from './models.js';
import { buildServer } from './server.js';
import { flushTelemetry } from './telemetry.js';

const config = loadConfig();

const checkpointer = await createCheckpointer(config);

const graph = buildGraph({
  models: buildModels(config),
  intakeClient: new IntakeClient(
    config.INTAKE_API_URL,
    config.INTAKE_API_TOKEN,
  ),
  searchClient: new SearchClient(
    config.INTAKE_API_URL,
    config.SEARCH_API_TOKEN,
  ),
  kb: {
    client: new KbClient(config.INTAKE_API_URL, config.SEARCH_API_TOKEN),
    mode: config.LANGGRAPH_KB_MODE,
  },
  guard: buildRetrievedTextGuard(config),
  checkpointer: checkpointer.saver,
});

const app = buildServer({ graph, apiToken: config.LANGGRAPH_API_TOKEN });
if (!config.LANGGRAPH_API_TOKEN)
  app.log.warn('LANGGRAPH_API_TOKEN is not set: the stream route returns 503');
if (!config.INTAKE_API_TOKEN) app.log.warn('INTAKE_API_TOKEN is not set');
if (
  !process.env.AWS_BEARER_TOKEN_BEDROCK &&
  !process.env.AWS_ACCESS_KEY_ID &&
  !process.env.AWS_PROFILE
)
  app.log.warn(
    'Bedrock has no credentials: every model call will fail. Run make bedrock-key',
  );

await app.listen({ host: '0.0.0.0', port: config.PORT });

// Close the server, then the database pool, then send the last telemetry
// batch, when Kubernetes stops the pod.
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, () => {
    void app
      .close()
      .then(() => checkpointer.close())
      .then(() => flushTelemetry())
      .finally(() => process.exit(0));
  });
