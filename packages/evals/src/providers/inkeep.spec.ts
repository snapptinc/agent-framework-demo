import type { CallApiContextParams } from 'promptfoo';
import { jsonResponse } from '../testing/fixtures.js';
import type { ChatSession, TurnResult } from '../types.js';
import { apiUrlFrom, checkBackend, turnTimeoutFrom } from './base.js';
import InkeepProvider from './inkeep.js';

const scenario = {
  id: 's',
  goal: 'g',
  turns: [{ say: 'hi' }],
  expect: {},
};
const context = (vars: Record<string, unknown>) =>
  ({ vars }) as unknown as CallApiContextParams;

function session(reply: Partial<TurnResult>): ChatSession {
  return {
    backend: 'inkeep',
    conversationId: 'eval-x',
    start: async () => {},
    send: async () => ({
      text: 'hello',
      components: [],
      toolCalls: [],
      ...reply,
    }),
    confirmTrip: async () => {},
  };
}

const configFetch = (backend: string) =>
  vi.fn(async () =>
    jsonResponse({ chatBackend: backend }),
  ) as unknown as typeof fetch;

describe('InkeepProvider', () => {
  it('has a stable id', () => {
    expect(new InkeepProvider().id()).toBe('travel-agent:inkeep');
  });

  it('returns output and metadata.toolCalls', async () => {
    const p = new InkeepProvider(
      {},
      {
        fetch: configFetch('inkeep'),
        createSession: () =>
          session({
            toolCalls: [
              { name: 'web_search', rawName: 'web_search', input: {} },
            ],
          }),
      },
    );
    const res = await p.callApi('s', context({ scenario }));
    expect(res.output).toBe('hello');
    expect(res.error).toBeUndefined();
    expect(res.metadata?.toolCalls).toEqual([
      {
        name: 'web_search',
        rawName: 'web_search',
        input: {},
        phase: 'intake',
        turn: 0,
      },
    ]);
  });

  it('maps a run error to error, keeping the metadata', async () => {
    const p = new InkeepProvider(
      {},
      {
        fetch: configFetch('inkeep'),
        createSession: () => session({ error: 'timeout', text: '' }),
      },
    );
    const res = await p.callApi('s', context({ scenario }));
    expect(res.error).toBe('turn 0 ("hi"): timeout');
    expect(res.output).toBeUndefined();
    expect(res.metadata?.conversationId).toBe('eval-x');
  });

  it('refuses to run against another backend', async () => {
    const createSession = vi.fn();
    const p = new InkeepProvider(
      { config: { apiUrl: 'http://api.test' } },
      { fetch: configFetch('parlant'), createSession },
    );
    const res = await p.callApi('s', context({ scenario }));
    expect(res.error).toBe(
      'the API at http://api.test serves parlant, not inkeep; restart it with CHAT_BACKEND=inkeep',
    );
    expect(createSession).not.toHaveBeenCalled();
  });

  it('errors on a test without a scenario', async () => {
    const p = new InkeepProvider(
      {},
      { fetch: configFetch('inkeep'), createSession: vi.fn() },
    );
    expect((await p.callApi('s', context({}))).error).toMatch(
      /no valid scenario/,
    );
  });
});

describe('checkBackend', () => {
  it('reports a non-2xx and an unreachable API', async () => {
    const bad = vi.fn(async () =>
      jsonResponse({}, 503),
    ) as unknown as typeof fetch;
    expect(await checkBackend('http://api.test', 'inkeep', bad)).toBe(
      'GET http://api.test/api/config failed: 503',
    );
    const down = vi.fn(async () => {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNREFUSED' },
      });
    }) as unknown as typeof fetch;
    expect(await checkBackend('http://api.test', 'inkeep', down)).toBe(
      'GET http://api.test/api/config: request failed: ECONNREFUSED',
    );
  });
});

describe('apiUrlFrom', () => {
  it('prefers config, then EVAL_API_URL, then localhost:3800', () => {
    expect(
      apiUrlFrom({ apiUrl: 'http://a' }, { EVAL_API_URL: 'http://b' }),
    ).toBe('http://a');
    expect(apiUrlFrom({}, { EVAL_API_URL: 'http://b' })).toBe('http://b');
    expect(apiUrlFrom(undefined, {})).toBe('http://localhost:3800');
  });
});

describe('turnTimeoutFrom', () => {
  it('reads a positive integer and ignores anything else', () => {
    expect(turnTimeoutFrom({ EVAL_TURN_TIMEOUT_MS: '300000' })).toBe(300000);
    expect(turnTimeoutFrom({ EVAL_TURN_TIMEOUT_MS: 'soon' })).toBeUndefined();
    expect(turnTimeoutFrom({})).toBeUndefined();
  });
});
