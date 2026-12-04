import {
  IntakeComponentDataSchema,
  LANGGRAPH_WIDGET_TOOLS,
  WIDGET_NOT_SHOWN_PREFIX,
} from '@travel-agent/shared';
import { normalizeToolName, type ToolCall, type TurnResult } from '../types.js';

interface GraphMessage {
  type?: string;
  id?: string;
  content?: unknown;
  name?: string;
  status?: string;
  tool_call_id?: string;
  tool_calls?: { id?: string; name: string; args?: unknown }[];
}

interface GraphValues {
  messages?: GraphMessage[];
  widgets?: Record<string, unknown>;
}

const WIDGETS = new Set<string>(LANGGRAPH_WIDGET_TOOLS);

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: { type?: string; text?: unknown }) =>
      b?.type === 'text' && typeof b.text === 'string' ? b.text : '',
    )
    .join('');
}

function outputOf(content: unknown): unknown {
  const text = textOf(content);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Builds one turn from the LangGraph run events `POST /api/langgraph/:id/stream`
 * relays, the way the web app reads them: the messages after the last guest
 * message in the last `values` event that has them (a run that stops on a
 * widget ends with one holding only `__interrupt__`). Widget calls become components, as
 * Inkeep reports them, and every other call becomes a tool call with its
 * result. An `error` event, or a run with no `values`, is a failed turn.
 */
export function reduceLangGraph(
  events: Iterable<{ event?: string; json: unknown }>,
): Omit<TurnResult, 'traceId'> {
  let values: GraphValues | undefined;
  let error: string | undefined;
  for (const { event, json } of events) {
    if (event === 'values' && (json as GraphValues)?.messages)
      values = json as GraphValues;
    else if (event === 'error')
      error ??= `stream error: ${JSON.stringify(json).slice(0, 200)}`;
  }
  const empty = { text: '', components: [], toolCalls: [] };
  if (!values?.messages) return { ...empty, error: error ?? 'empty stream' };

  const messages = values.messages;
  const lastGuest = messages.map((m) => m.type).lastIndexOf('human');
  const turn = messages.slice(lastGuest + 1);
  const results = new Map(
    turn
      .filter((m) => m.type === 'tool' && m.tool_call_id)
      .map((m) => [m.tool_call_id!, m]),
  );
  const notShown = (id?: string) =>
    !!id &&
    textOf(results.get(id)?.content).startsWith(WIDGET_NOT_SHOWN_PREFIX);

  const texts: string[] = [];
  const components: TurnResult['components'] = [];
  const toolCalls: ToolCall[] = [];
  for (const m of turn) {
    if (m.type !== 'ai') continue;
    const calls = m.tool_calls ?? [];
    const rejected = calls.length > 0 && calls.every((c) => notShown(c.id));
    const text = rejected ? '' : textOf(m.content);
    if (text) texts.push(text);
    for (const call of calls) {
      if (WIDGETS.has(call.name)) {
        if (notShown(call.id) || !call.id) continue;
        const widget = IntakeComponentDataSchema.safeParse(
          values.widgets?.[call.id],
        );
        if (widget.success) components.push(widget.data);
        continue;
      }
      const result = call.id ? results.get(call.id) : undefined;
      toolCalls.push({
        name: normalizeToolName(call.name),
        rawName: call.name,
        input: call.args,
        ...(result && { output: outputOf(result.content) }),
        ...(result?.status === 'error' && { error: true }),
      });
    }
  }
  return {
    text: texts.join('\n\n'),
    components,
    toolCalls,
    ...(error && { error }),
  };
}
