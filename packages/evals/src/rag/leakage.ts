import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  BedrockAgentRuntimeClient,
  RetrieveCommand,
} from '@aws-sdk/client-bedrock-agent-runtime';
import { KbSearchResponseSchema } from '@travel-agent/shared';
import { DEFAULT_API_URL } from '../providers/base.js';
import { loadQuestions, type Question } from './questions.js';

export const DEFAULT_KB_ID = 'BWJBTBFEJV';

export interface RetrievedSource {
  sourceId: string;
  visibility?: string;
}

/** Unfiltered Retrieve: what the KB holds for a query, internal articles included. */
export type RetrieveFn = (query: string) => Promise<RetrievedSource[]>;

export function bedrockRetrieve(
  kbId: string,
  region: string,
  client = new BedrockAgentRuntimeClient({ region }),
): RetrieveFn {
  return async (query) => {
    const out = await client.send(
      new RetrieveCommand({
        knowledgeBaseId: kbId,
        retrievalQuery: { text: query },
        retrievalConfiguration: {
          managedSearchConfiguration: { numberOfResults: 10 },
        },
      }),
    );
    return (out.retrievalResults ?? []).flatMap((r) => {
      const meta = (r.metadata ?? {}) as Record<string, unknown>;
      return typeof meta.source_id === 'string'
        ? [
            {
              sourceId: meta.source_id,
              visibility:
                typeof meta.visibility === 'string'
                  ? meta.visibility
                  : undefined,
            },
          ]
        : [];
    });
  };
}

/** Every article id the KB returns for these questions that isn't public. */
export async function buildInternalList(
  questions: Question[],
  retrieve: RetrieveFn,
): Promise<string[]> {
  const ids = new Set<string>();
  for (const q of questions)
    for (const s of await retrieve(q.question))
      if (s.visibility !== 'public') ids.add(s.sourceId);
  return [...ids].sort();
}

export function parseIdList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface LeakageDeps {
  env: Record<string, string | undefined>;
  fetch: typeof fetch;
  retrieve?: RetrieveFn;
  log: (line: string) => void;
}

const USAGE =
  'usage: npm run leakage -- --questions <path> [--internal-ids A32,...] [--allow-empty]';

/**
 * The model-free leakage check from Ticket 2's plan: builds the internal list
 * (or takes `--internal-ids`), then posts each question to `POST /api/search/kb`
 * and fails if any internal id comes back. Returns the exit code.
 */
export async function leakage(
  argv: string[],
  deps: LeakageDeps,
): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      questions: { type: 'string' },
      'internal-ids': { type: 'string' },
      'allow-empty': { type: 'boolean', default: false },
    },
  });
  const { env, log } = deps;
  if (!values.questions) {
    log(USAGE);
    return 2;
  }
  const token = env.SEARCH_API_TOKEN;
  if (!token) {
    log(
      'SEARCH_API_TOKEN is not set (make env writes it to .env); it must match the API',
    );
    return 2;
  }
  const questions = loadQuestions(values.questions);

  const internal = values['internal-ids']
    ? parseIdList(values['internal-ids'])
    : await buildInternalList(
        questions,
        deps.retrieve ??
          bedrockRetrieve(
            env.KB_ID || DEFAULT_KB_ID,
            env.KB_REGION || env.AWS_REGION || 'us-west-2',
          ),
      );
  log(`internal ids (${internal.length}): ${internal.join(', ') || 'none'}`);
  if (!internal.length && !values['allow-empty']) {
    log(
      'the internal list is empty, so the check would pass trivially; pass --allow-empty to accept that',
    );
    return 1;
  }

  const apiUrl = env.EVAL_API_URL || DEFAULT_API_URL;
  const internalSet = new Set(internal);
  let leaks = 0;
  for (const q of questions) {
    const res = await deps.fetch(new URL('/api/search/kb', apiUrl), {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-search-client': 'unknown',
      },
      body: JSON.stringify({ query: q.question.slice(0, 300), maxResults: 5 }),
    });
    if (!res.ok) {
      log(`question ${q.index}: POST /api/search/kb failed: ${res.status}`);
      return 1;
    }
    const body = KbSearchResponseSchema.parse(await res.json());
    const leaked = body.passages
      .map((p) => p.sourceId)
      .filter((id) => internalSet.has(id));
    if (leaked.length) {
      leaks++;
      log(
        `LEAK question ${q.index}${q.id ? ` (${q.id})` : ''}: ${[...new Set(leaked)].join(', ')}`,
      );
    }
  }
  log(`${leaks} of ${questions.length} questions returned an internal article`);
  return leaks ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  leakage(process.argv.slice(2), {
    env: process.env,
    fetch,
    log: (line) => console.log(line),
  }).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(2);
    },
  );
}
