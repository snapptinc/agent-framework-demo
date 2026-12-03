export interface SseEvent {
  event?: string;
  data: string;
}

/**
 * Yields server-sent events from a response body, joining multi-line `data:`
 * fields and handling events split across chunks. `[DONE]` is skipped.
 */
export async function* readSse(
  body: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = '';
  let event: string | undefined;
  let data: string[] = [];

  function* flush(): Generator<SseEvent> {
    if (data.length) {
      const joined = data.join('\n');
      if (joined !== '[DONE]') yield { event, data: joined };
    }
    event = undefined;
    data = [];
  }

  function* consume(line: string): Generator<SseEvent> {
    if (line === '') return yield* flush();
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
  }

  for await (const chunk of body) {
    buffer +=
      typeof chunk === 'string'
        ? chunk
        : decoder.decode(chunk, { stream: true });
    let newline: number;
    while ((newline = buffer.search(/\r?\n/)) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(
        buffer[newline] === '\r' ? newline + 2 : newline + 1,
      );
      yield* consume(line);
    }
  }
  buffer += decoder.decode();
  if (buffer) yield* consume(buffer);
  yield* flush();
}

/** Parses each event's data as JSON, skipping payloads that aren't JSON. */
export async function* readJsonSse(
  body: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<{ event?: string; json: unknown }> {
  for await (const { event, data } of readSse(body)) {
    const json = tryJson(data);
    if (json !== undefined) yield { event, json };
  }
}

export function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
