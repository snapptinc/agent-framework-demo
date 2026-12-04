import { IntakeComponentDataSchema } from '@travel-agent/shared';
import { normalizeToolName, type ToolCall, type TurnResult } from '../types.js';

interface Chunk {
  type?: string;
  delta?: string;
  data?: unknown;
  toolCallId?: string;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

/**
 * Builds one turn from an AI SDK UI message stream (the Inkeep chat route), the
 * way the web app reads it: text deltas, `data-component` widgets, tool parts
 * paired by call id, and failures Inkeep reports as `data-operation` parts.
 */
export function reduceAiSdk(
  chunks: Iterable<unknown>,
): Omit<TurnResult, 'traceId'> {
  let text = '';
  let finished = false;
  let error: string | undefined;
  const components: TurnResult['components'] = [];
  const calls = new Map<string, ToolCall>();

  const call = (c: Chunk): ToolCall => {
    const id = c.toolCallId ?? `call-${calls.size}`;
    let existing = calls.get(id);
    if (!existing) {
      const rawName = c.toolName ?? 'unknown';
      existing = {
        name: normalizeToolName(rawName),
        rawName,
        input: undefined,
      };
      calls.set(id, existing);
    }
    return existing;
  };

  for (const raw of chunks) {
    const c = (raw ?? {}) as Chunk;
    switch (c.type) {
      case 'text-delta':
        text += c.delta ?? '';
        break;
      case 'data-component': {
        const parsed = IntakeComponentDataSchema.safeParse(c.data);
        if (parsed.success) components.push(parsed.data);
        break;
      }
      case 'data-operation': {
        const data = c.data as { type?: string; message?: string } | undefined;
        if (data?.type === 'error')
          error ??= `agent error: ${data.message ?? 'unknown'}`;
        else if (data?.type === 'completion') finished = true;
        break;
      }
      case 'error':
        error ??= `stream error: ${c.errorText ?? 'unknown'}`;
        break;
      case 'tool-input-start':
        call(c);
        break;
      case 'tool-input-available':
        call(c).input = c.input;
        break;
      case 'tool-input-error':
        Object.assign(call(c), { input: c.input, error: true });
        break;
      case 'tool-output-available': {
        const tc = call(c);
        tc.output = c.output;
        if ((c.output as { isError?: unknown } | null)?.isError === true)
          tc.error = true;
        break;
      }
      case 'tool-output-error':
        Object.assign(call(c), { output: c.errorText, error: true });
        break;
      case 'finish':
        finished = true;
        break;
    }
  }

  if (!error && !text.trim() && !components.length)
    error = finished ? 'empty reply' : 'stream ended early with no reply';

  return {
    text,
    components,
    toolCalls: [...calls.values()],
    ...(error && { error }),
  };
}
