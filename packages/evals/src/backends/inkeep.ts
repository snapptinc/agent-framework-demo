import type {
  GuestIdentity,
  TripBriefProps,
  WidgetAnswer,
} from '@travel-agent/shared';
import { reduceAiSdk } from '../streams/aiSdk.js';
import { readJsonSse } from '../streams/sse.js';
import type { ChatSession, TurnResult } from '../types.js';
import {
  IntakeClient,
  TURN_TIMEOUT_MS,
  describeFetchError,
  newTraceparent,
  randomId,
  type Fetch,
} from './http.js';

export interface SessionOptions {
  apiUrl: string;
  conversationId?: string;
  fetch?: Fetch;
  turnTimeoutMs?: number;
}

/** One guest conversation through `POST /api/chat`, as the web app's Inkeep engine sends it. */
export class InkeepSession implements ChatSession {
  readonly backend = 'inkeep' as const;
  readonly conversationId: string;
  private readonly intake: IntakeClient;
  private readonly fetchFn: Fetch;

  constructor(private readonly options: SessionOptions) {
    this.conversationId = options.conversationId ?? randomId();
    this.fetchFn = options.fetch ?? fetch;
    this.intake = new IntakeClient(
      options.apiUrl,
      this.conversationId,
      this.fetchFn,
    );
  }

  start(identity: GuestIdentity): Promise<void> {
    return this.intake.claim(identity);
  }

  async send(text: string, _answer?: WidgetAnswer): Promise<TurnResult> {
    const { traceId, traceparent } = newTraceparent();
    try {
      const res = await this.fetchFn(
        new URL('/api/chat', this.options.apiUrl),
        {
          method: 'POST',
          signal: AbortSignal.timeout(
            this.options.turnTimeoutMs ?? TURN_TIMEOUT_MS,
          ),
          headers: {
            'content-type': 'application/json',
            ...this.intake.headers(),
            traceparent,
          },
          body: JSON.stringify({
            id: this.conversationId,
            messages: [
              {
                id: randomId('msg'),
                role: 'user',
                parts: [{ type: 'text', text }],
              },
            ],
          }),
        },
      );
      if (!res.ok || !res.body)
        return emptyTurn(traceId, `POST /api/chat failed: ${res.status}`);
      const chunks: unknown[] = [];
      for await (const { json } of readJsonSse(res.body)) chunks.push(json);
      return { ...reduceAiSdk(chunks), traceId };
    } catch (err) {
      return emptyTurn(traceId, describeFetchError(err));
    }
  }

  async confirmTrip(brief: TripBriefProps): Promise<void> {
    await this.intake.put('trip', brief);
  }
}

export function emptyTurn(
  traceId: string | undefined,
  error: string,
): TurnResult {
  return { text: '', components: [], toolCalls: [], traceId, error };
}
