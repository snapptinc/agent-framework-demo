import { ServiceUnavailableException } from '@nestjs/common';
import type { KbPassage } from '@travel-agent/shared';

/** A validated request, defaults applied. */
export interface RetrieverRequest {
  query: string;
  maxResults: number;
}

/** A passage plus the article's visibility, which the service checks and drops. */
export type RetrievedPassage = KbPassage & { visibility: string | undefined };

/** A knowledge base backend: Bedrock, or `off` when no KB is configured. */
export interface KbRetriever {
  /** `false` for the `off` retriever. */
  readonly enabled: boolean;
  retrieve(
    req: RetrieverRequest,
    signal: AbortSignal,
  ): Promise<RetrievedPassage[]>;
}

/** Injection token for the configured retriever. Specs override it with a stub. */
export const KB_RETRIEVER = Symbol('KB_RETRIEVER');

export const KbErrorTypes = [
  'timeout',
  'credentials',
  'access_denied',
  'throttled',
  'not_found',
  'validation',
  'aws_error',
] as const;
export type KbErrorType = (typeof KbErrorTypes)[number];

/**
 * A retriever failure. Carries only a category, never the AWS message, request
 * or query, so nothing sensitive reaches logs, spans or the agent.
 */
export class KbError extends Error {
  constructor(readonly type: KbErrorType) {
    super(`Knowledge base error (${type})`);
    this.name = 'KbError';
  }
}

export const offRetriever: KbRetriever = {
  enabled: false,
  retrieve() {
    return Promise.reject(
      new ServiceUnavailableException('Help article search is turned off'),
    );
  },
};
