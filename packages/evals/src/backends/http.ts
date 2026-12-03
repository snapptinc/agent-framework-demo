import { randomBytes } from 'node:crypto';
import { CONVERSATION_KEY_HEADER } from '@travel-agent/shared';

export type Fetch = typeof fetch;

export const TURN_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 15_000;

export function randomId(prefix = 'eval'): string {
  return `${prefix}-${randomBytes(9).toString('base64url')}`;
}

/** A fresh W3C trace context, so each turn starts its own trace in Tempo and Phoenix. */
export function newTraceparent(): { traceId: string; traceparent: string } {
  const traceId = randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  return { traceId, traceparent: `00-${traceId}-${spanId}-01` };
}

export function describeFetchError(err: unknown): string {
  if (
    err instanceof Error &&
    (err.name === 'TimeoutError' || err.name === 'AbortError')
  )
    return 'timeout';
  const cause = (err as { cause?: { code?: string } } | undefined)?.cause?.code;
  return `request failed: ${cause ?? (err instanceof Error ? err.message : String(err))}`;
}

/**
 * The intake routes every backend shares: the identity claim that returns the
 * conversation key, and the trip confirm.
 */
export class IntakeClient {
  key?: string;

  constructor(
    private readonly apiUrl: string,
    readonly conversationId: string,
    private readonly fetchFn: Fetch,
  ) {}

  async put(path: 'identity' | 'trip', body: unknown): Promise<unknown> {
    const url = new URL(
      `/api/intake/${encodeURIComponent(this.conversationId)}/${path}`,
      this.apiUrl,
    );
    const res = await this.fetchFn(url, {
      method: 'PUT',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        ...(this.key && { [CONVERSATION_KEY_HEADER]: this.key }),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`PUT intake/${path} failed: ${res.status}`);
    return res.json();
  }

  async claim(identity: unknown): Promise<void> {
    const res = (await this.put('identity', identity)) as {
      conversationKey?: unknown;
    };
    if (typeof res?.conversationKey !== 'string')
      throw new Error('PUT intake/identity returned no conversation key');
    this.key = res.conversationKey;
  }

  headers(): Record<string, string> {
    if (!this.key) throw new Error('session not started');
    return { [CONVERSATION_KEY_HEADER]: this.key };
  }
}
