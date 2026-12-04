import type {
  GuestIdentity,
  TripBriefProps,
  WidgetAnswer,
} from '@travel-agent/shared';
import { reduceLangGraph } from '../streams/langgraph.js';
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
import { emptyTurn, type SessionOptions } from './inkeep.js';

/**
 * One guest conversation through `POST /api/langgraph/:id/stream`, as the web
 * app's LangGraph engine sends it: a guest message as run input, a widget
 * answer as a resume command.
 */
export class LangGraphSession implements ChatSession {
  readonly backend = 'langgraph' as const;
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

  async send(text: string, answer?: WidgetAnswer): Promise<TurnResult> {
    const { traceId, traceparent } = newTraceparent();
    const route = `/api/langgraph/${encodeURIComponent(this.conversationId)}/stream`;
    try {
      const res = await this.fetchFn(new URL(route, this.options.apiUrl), {
        method: 'POST',
        signal: AbortSignal.timeout(
          this.options.turnTimeoutMs ?? TURN_TIMEOUT_MS,
        ),
        headers: {
          'content-type': 'application/json',
          ...this.intake.headers(),
          traceparent,
        },
        body: JSON.stringify(
          answer
            ? { command: { resume: answer } }
            : { input: { messages: [{ type: 'human', content: text }] } },
        ),
      });
      if (!res.ok || !res.body)
        return emptyTurn(traceId, `POST ${route} failed: ${res.status}`);
      const events: { event?: string; json: unknown }[] = [];
      for await (const e of readJsonSse(res.body)) events.push(e);
      return { ...reduceLangGraph(events), traceId };
    } catch (err) {
      return emptyTurn(traceId, describeFetchError(err));
    }
  }

  async confirmTrip(brief: TripBriefProps): Promise<void> {
    await this.intake.put('trip', brief);
  }
}
