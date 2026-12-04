import { ChatRequestSchema } from '../../../../apps/api/src/chat/chat.schema.js';
import { fixture, jsonResponse, sseResponse } from '../testing/fixtures.js';
import { InkeepSession } from './inkeep.js';

const identity = {
  givenName: 'Ada',
  surname: 'Lovelace',
  prefix: 'Dr' as const,
};
const apiUrl = 'http://api.test';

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

describe('InkeepSession', () => {
  it('claims the conversation with the identity and keeps the key', async () => {
    const { fetch, calls } = stubFetch(jsonResponse({ conversationKey: 'k1' }));
    const s = new InkeepSession({ apiUrl, conversationId: 'eval-1', fetch });
    await s.start(identity);
    expect(calls[0].url).toBe('http://api.test/api/intake/eval-1/identity');
    expect(calls[0].init.method).toBe('PUT');
    expect(JSON.parse(calls[0].init.body as string)).toEqual(identity);
  });

  it('fails start when the API returns no key', async () => {
    const { fetch } = stubFetch(jsonResponse({}));
    await expect(
      new InkeepSession({ apiUrl, fetch }).start(identity),
    ).rejects.toThrow(/no conversation key/);
  });

  it('sends a turn the API accepts, with the key and a traceparent', async () => {
    const { fetch, calls } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      sseResponse(fixture('inkeep-intake-destination.sse')),
    );
    const s = new InkeepSession({ apiUrl, conversationId: 'eval-1', fetch });
    await s.start(identity);
    const turn = await s.send('Lisbon, Portugal', { type: 'confirm' });

    const { init, url } = calls[1];
    expect(url).toBe('http://api.test/api/chat');
    expect(header(init, 'x-conversation-key')).toBe('k1');
    const traceparent = header(init, 'traceparent');
    expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(turn.traceId).toBe(traceparent.split('-')[1]);
    const body = JSON.parse(init.body as string);
    expect(ChatRequestSchema.safeParse(body).success).toBe(true);
    expect(body.messages[0].parts[0].text).toBe('Lisbon, Portugal');
    expect(turn.text).toMatch(/Lisbon/);
  });

  it('gives an error with the status on a non-2xx', async () => {
    const { fetch } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      jsonResponse({ message: 'Agent service error (500)' }, 502),
    );
    const s = new InkeepSession({ apiUrl, fetch });
    await s.start(identity);
    const turn = await s.send('hi');
    expect(turn.error).toBe('POST /api/chat failed: 502');
    expect(turn.traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('gives error "timeout" when the turn times out', async () => {
    const timeout = new DOMException('timed out', 'TimeoutError');
    const { fetch } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      timeout,
    );
    const s = new InkeepSession({ apiUrl, fetch });
    await s.start(identity);
    expect((await s.send('hi')).error).toBe('timeout');
  });

  it('names the network error when the API is unreachable', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED' },
    });
    const { fetch } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      refused,
    );
    const s = new InkeepSession({ apiUrl, fetch });
    await s.start(identity);
    expect((await s.send('hi')).error).toBe('request failed: ECONNREFUSED');
  });

  it('refuses to send before start', async () => {
    const { fetch } = stubFetch();
    expect(
      (await new InkeepSession({ apiUrl, fetch }).send('hi')).error,
    ).toMatch(/session not started/);
  });

  it('confirms the trip with the brief and the key', async () => {
    const brief = {
      destination: 'Lisbon',
      purpose: 'a wedding',
      interests: [],
    };
    const { fetch, calls } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      jsonResponse({ briefConfirmed: 'yes' }),
    );
    const s = new InkeepSession({ apiUrl, conversationId: 'eval-1', fetch });
    await s.start(identity);
    await s.confirmTrip(brief);
    expect(calls[1].url).toBe('http://api.test/api/intake/eval-1/trip');
    expect(header(calls[1].init, 'x-conversation-key')).toBe('k1');
    expect(JSON.parse(calls[1].init.body as string)).toEqual(brief);
  });

  it('throws when the trip PUT fails', async () => {
    const { fetch } = stubFetch(
      jsonResponse({ conversationKey: 'k1' }),
      jsonResponse({}, 401),
    );
    const s = new InkeepSession({ apiUrl, fetch });
    await s.start(identity);
    await expect(
      s.confirmTrip({ destination: 'x', purpose: 'y', interests: [] }),
    ).rejects.toThrow('PUT intake/trip failed: 401');
  });
});
