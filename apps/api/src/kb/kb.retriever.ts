import {
  RetrieveCommand,
  type RetrievalFilter,
} from '@aws-sdk/client-bedrock-agent-runtime';
import { ServiceUnavailableException } from '@nestjs/common';

/** A hit, with the tags the service checks before anything leaves the API. */
export interface KbHit {
  documentId: string;
  title: string;
  text: string;
  score?: number;
  status?: string;
  visibility?: string;
  audience?: string[];
}

export interface KbRetrieveInput {
  query: string;
  maxResults: number;
}

export interface KbRetriever {
  /** `false` when no knowledge base is configured: the service answers 503. */
  readonly enabled: boolean;
  retrieve(req: KbRetrieveInput, signal: AbortSignal): Promise<KbHit[]>;
}

/** Injection token for the configured retriever. Specs override it with a stub. */
export const KB_RETRIEVER = Symbol('KB_RETRIEVER');

/** A retrieval failure. Carries only the AWS error name, never its message. */
export class KbRetrieverError extends Error {
  constructor(readonly awsName: string) {
    super(`Knowledge base error (${awsName})`);
    this.name = 'KbRetrieverError';
  }
}

/**
 * What a guest may see: active, public articles written for customers. The
 * knowledge base's metadata filters only apply when the caller sends them, so
 * every call sends this one, and `isGuestVisible` checks each hit again.
 */
export const GUEST_FILTER: RetrievalFilter = {
  andAll: [
    { equals: { key: 'status', value: 'active' } },
    { equals: { key: 'visibility', value: 'public' } },
    { listContains: { key: 'audience', value: 'customer' } },
  ],
};

export function isGuestVisible(hit: KbHit): boolean {
  return (
    hit.status === 'active' &&
    hit.visibility === 'public' &&
    (hit.audience ?? []).includes('customer')
  );
}

export const offRetriever: KbRetriever = {
  enabled: false,
  retrieve() {
    return Promise.reject(
      new ServiceUnavailableException('The knowledge base is turned off'),
    );
  },
};

interface Sender {
  send(
    command: RetrieveCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<unknown>;
}

const str = (value: unknown) => (typeof value === 'string' ? value : undefined);

/** Retrieve from a managed Bedrock knowledge base. */
export class BedrockKbRetriever implements KbRetriever {
  readonly enabled = true;

  constructor(
    private readonly client: Sender,
    private readonly knowledgeBaseId: string,
  ) {}

  async retrieve(req: KbRetrieveInput, signal: AbortSignal): Promise<KbHit[]> {
    let response: {
      retrievalResults?: {
        content?: { text?: string };
        score?: number;
        metadata?: Record<string, unknown>;
      }[];
    };
    try {
      response = (await this.client.send(
        new RetrieveCommand({
          knowledgeBaseId: this.knowledgeBaseId,
          retrievalQuery: { text: req.query },
          retrievalConfiguration: {
            managedSearchConfiguration: {
              numberOfResults: req.maxResults,
              filter: GUEST_FILTER,
            },
          },
        }),
        { abortSignal: signal },
      )) as typeof response;
    } catch (err) {
      throw new KbRetrieverError(err instanceof Error ? err.name : 'Error');
    }
    return (response.retrievalResults ?? []).map((r) => {
      const m = r.metadata ?? {};
      const fromUri = str(m._source_uri)
        ?.split('/')
        .at(-1)
        ?.replace(/\.md$/, '');
      const documentId = str(m.source_id) ?? fromUri ?? 'unknown';
      return {
        documentId,
        title: str(m.title) ?? documentId,
        text: r.content?.text ?? '',
        score: r.score,
        status: str(m.status),
        visibility: str(m.visibility),
        audience: Array.isArray(m.audience)
          ? m.audience.filter((a): a is string => typeof a === 'string')
          : undefined,
      };
    });
  }
}
