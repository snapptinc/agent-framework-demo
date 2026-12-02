import {
  BedrockAgentRuntimeClient,
  RetrieveCommand,
  type KnowledgeBaseRetrievalResult,
} from '@aws-sdk/client-bedrock-agent-runtime';
import { PASSAGE_MAX_CHARS } from '@travel-agent/shared';
import {
  KbError,
  type KbErrorType,
  type KbRetriever,
  type RetrievedPassage,
  type RetrieverRequest,
} from './knowledge.retriever.js';

/** Sent on every Retrieve call. No caller input can change or remove it. */
export const PUBLIC_ONLY = {
  equals: { key: 'visibility', value: 'public' },
} as const;

/** The part of the AWS client this uses, so specs can pass a fake. */
export interface RetrieveClient {
  send(
    command: RetrieveCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<{ retrievalResults?: KnowledgeBaseRetrievalResult[] }>;
}

const ERROR_TYPES: Record<string, KbErrorType> = {
  CredentialsProviderError: 'credentials',
  ExpiredTokenException: 'credentials',
  UnrecognizedClientException: 'credentials',
  InvalidSignatureException: 'credentials',
  AccessDeniedException: 'access_denied',
  ThrottlingException: 'throttled',
  ResourceNotFoundException: 'not_found',
  ValidationException: 'validation',
  AbortError: 'timeout',
  TimeoutError: 'timeout',
};

/**
 * Bedrock Agent Runtime `Retrieve` on one knowledge base. Credentials come
 * from the SDK's default chain (env vars in the cluster, `AWS_PROFILE` on a
 * laptop). Result locations and `_`-prefixed metadata are never copied.
 */
export class BedrockKbRetriever implements KbRetriever {
  readonly enabled = true;

  constructor(
    readonly kbId: string,
    readonly region: string,
    private readonly client: RetrieveClient = new BedrockAgentRuntimeClient({
      region,
    }),
  ) {}

  async retrieve(
    req: RetrieverRequest,
    signal: AbortSignal,
  ): Promise<RetrievedPassage[]> {
    const command = new RetrieveCommand({
      knowledgeBaseId: this.kbId,
      retrievalQuery: { text: req.query },
      retrievalConfiguration: {
        managedSearchConfiguration: {
          numberOfResults: req.maxResults,
          filter: PUBLIC_ONLY,
        },
      },
    });
    let results: KnowledgeBaseRetrievalResult[];
    try {
      const out = await this.client.send(command, { abortSignal: signal });
      results = out.retrievalResults ?? [];
    } catch (err) {
      throw new KbError(
        signal.aborted
          ? 'timeout'
          : (ERROR_TYPES[err instanceof Error ? err.name : ''] ?? 'aws_error'),
      );
    }
    return results.flatMap(toPassage);
  }
}

function toPassage(r: KnowledgeBaseRetrievalResult): RetrievedPassage[] {
  const meta = (r.metadata ?? {}) as Record<string, unknown>;
  const sourceId = str(meta.source_id);
  const text = r.content?.text;
  if (!sourceId || !text) return [];
  const passage: RetrievedPassage = {
    sourceId,
    title: str(meta.title) ?? sourceId,
    score: r.score ?? 0,
    text: text.slice(0, PASSAGE_MAX_CHARS),
    visibility: str(meta.visibility),
  };
  const category = str(meta.category);
  if (category) passage.category = category;
  const effective = effectiveDate(meta.effective);
  if (effective) passage.effective = effective;
  return [passage];
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** The KB stores dates as numbers like `20260301.0`. */
function effectiveDate(value: unknown): string | undefined {
  const digits =
    typeof value === 'number'
      ? String(Math.trunc(value))
      : typeof value === 'string'
        ? value.replace(/\.0+$/, '')
        : '';
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(digits);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
}
