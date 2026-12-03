import { LangGraphStreamRequestSchema } from '@travel-agent/shared';
import { jsonResponse, sseResponse } from '../testing/fixtures.js';
import { LangGraphSession } from './langgraph.js';

const identity = {
  givenName: 'Ada',
  surname: 'Lovelace',
  prefix: 'Dr' as const,
};
const apiUrl = 'http://api.test';

const stream = [
  'event: metadata',
  'data: {"run_id":"r1"}',
  '',
  'event: values',
  'data: {"messages":[{"type":"human","content":"Lisbon"},{"type":"ai","content":"And what brings you to Lisbon?"}],"widgets":{}}',
  '',
  '',
].join('\n');

function stubFetch(...responses: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no stub response left');
    if (next instanceof Error) throw next;
    return next;
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const header = (init: RequestInit, name: string) =>
  (init.headers as Record<string, string>)[name];

describe('LangGraphSession', () => {
  it('sends a guest message as run input, with the key and a traceparent', async () => {
    const { fetch, calls } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      sseResponse(stream),
    );
    const s = new LangGraphSession({ apiUrl, conversationId: 'eval-1', fetch });
    await s.start(identity);
    const turn = await s.send('Lisbon');

    const { init, url } = calls[1];
    expect(url).toBe('http://api.test/api/langgraph/eval-1/stream');
    expect(header(init, 'x-conversation-key')).toBe('k1');
    expect(turn.traceId).toBe(header(init, 'traceparent').split('-')[1]);
    const body = JSON.parse(init.body as string);
    expect(LangGraphStreamRequestSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({
      input: { messages: [{ type: 'human', content: 'Lisbon' }] },
    });
    expect(turn.text).toBe('And what brings you to Lisbon?');
  });

  it('sends a widget answer as a resume command', async () => {
    const { fetch, calls } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      sseResponse(stream),
    );
    const s = new LangGraphSession({ apiUrl, conversationId: 'eval-1', fetch });
    await s.start(identity);
    await s.send('That all looks perfect.', { type: 'confirm' });
    const body = JSON.parse(calls[1].init.body as string);
    expect(LangGraphStreamRequestSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({ command: { resume: { type: 'confirm' } } });
  });

  it('gives an error with the status on a non-2xx', async () => {
    const { fetch } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      jsonResponse({ message: 'nope' }, 503),
    );
    const s = new LangGraphSession({ apiUrl, conversationId: 'eval-1', fetch });
    await s.start(identity);
    expect((await s.send('hi')).error).toBe(
      'POST /api/langgraph/eval-1/stream failed: 503',
    );
  });
});
