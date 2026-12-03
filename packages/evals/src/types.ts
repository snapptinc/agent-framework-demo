import {
  KB_SEARCH_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
  type ChatBackend,
  type GuestIdentity,
  type IntakeComponentData,
  type TripBriefProps,
  type WidgetAnswer,
} from '@travel-agent/shared';

export interface ToolCall {
  name: string;
  rawName: string;
  input: unknown;
  output?: unknown;
  error?: boolean;
}

export interface TurnResult {
  text: string;
  components: IntakeComponentData[];
  toolCalls: ToolCall[];
  traceId?: string;
  error?: string;
}

export type Phase = 'intake' | 'planner';

export interface ChatSession {
  readonly backend: ChatBackend;
  readonly conversationId: string;
  start(identity: GuestIdentity): Promise<void>;
  send(text: string, answer?: WidgetAnswer): Promise<TurnResult>;
  confirmTrip(brief: TripBriefProps): Promise<void>;
}

export const KNOWN_TOOLS = [WEB_SEARCH_TOOL_NAME, KB_SEARCH_TOOL_NAME] as const;

/** Maps namespaced MCP names like `travel-search_web_search` to the shared tool name. */
export function normalizeToolName(raw: string): string {
  for (const known of KNOWN_TOOLS)
    if (raw === known || raw.endsWith(`_${known}`) || raw.endsWith(`-${known}`))
      return known;
  return raw;
}
