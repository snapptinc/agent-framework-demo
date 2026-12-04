import { AppConfigSchema, type ChatBackend } from '@travel-agent/shared';
import type {
  ApiProvider,
  CallApiContextParams,
  ProviderOptions,
  ProviderResponse,
} from 'promptfoo';
import { describeFetchError, type Fetch } from '../backends/http.js';
import { runScenario } from '../driver.js';
import { ScenarioSchema } from '../scenario.js';
import type { ChatSession } from '../types.js';

export const DEFAULT_API_URL = 'http://localhost:3800';

export function apiUrlFrom(
  config: { apiUrl?: string } | undefined,
  env: Record<string, string | undefined> = process.env,
): string {
  return config?.apiUrl || env.EVAL_API_URL || DEFAULT_API_URL;
}

/** `EVAL_TURN_TIMEOUT_MS`, or undefined for the 120 s default. */
export function turnTimeoutFrom(
  env: Record<string, string | undefined>,
): number | undefined {
  const ms = Number(env.EVAL_TURN_TIMEOUT_MS);
  return Number.isInteger(ms) && ms > 0 ? ms : undefined;
}

/** An error message if the API serves another backend (or can't be reached), else undefined. */
export async function checkBackend(
  apiUrl: string,
  expected: ChatBackend,
  fetchFn: Fetch = fetch,
): Promise<string | undefined> {
  try {
    const res = await fetchFn(new URL('/api/config', apiUrl), {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return `GET ${apiUrl}/api/config failed: ${res.status}`;
    const { chatBackend } = AppConfigSchema.parse(await res.json());
    return chatBackend === expected
      ? undefined
      : `the API at ${apiUrl} serves ${chatBackend}, not ${expected}; restart it with CHAT_BACKEND=${expected}`;
  } catch (err) {
    return `GET ${apiUrl}/api/config: ${describeFetchError(err)}`;
  }
}

export interface ProviderDeps {
  createSession: (apiUrl: string) => ChatSession;
  fetch?: Fetch;
}

/** A Promptfoo provider that replays the test's scenario through one backend. */
export abstract class ScenarioProvider implements ApiProvider {
  abstract readonly backend: ChatBackend;
  protected abstract readonly deps: ProviderDeps;
  readonly config: { apiUrl?: string };

  constructor(options: ProviderOptions = {}) {
    this.config = options.config ?? {};
  }

  id(): string {
    return `travel-agent:${this.backend}`;
  }

  async callApi(
    _prompt: string,
    context?: CallApiContextParams,
  ): Promise<ProviderResponse> {
    const apiUrl = apiUrlFrom(this.config);
    const mismatch = await checkBackend(apiUrl, this.backend, this.deps.fetch);
    if (mismatch) return { error: mismatch };
    const parsed = ScenarioSchema.safeParse(context?.vars.scenario);
    if (!parsed.success)
      return {
        error: `test has no valid scenario var: ${parsed.error.message}`,
      };
    const run = await runScenario(this.deps.createSession(apiUrl), parsed.data);
    return run.error
      ? { error: run.error, metadata: { ...run.metadata } }
      : { output: run.output, metadata: { ...run.metadata } };
  }
}
