import { ToolMessage } from '@langchain/core/messages';
import {
  KB_SEARCH_TOOL_DESCRIPTION,
  KB_SEARCH_TOOL_NAME,
} from '@travel-agent/shared';
import { SearchClient } from '../apiClient.js';
import { KB_UNAVAILABLE, kbSearchTool } from './kbSearch.js';

const response = {
  query: 'cancellation fee',
  retrievedAt: '2026-12-02T00:00:00Z',
  passages: [
    {
      sourceId: 'A24',
      title: 'Cancelling a booking',
      score: 0.6,
      text: 'Fees apply.',
    },
  ],
};

function run(fetchFn: typeof fetch, args: Record<string, unknown>) {
  const kb = kbSearchTool(
    new SearchClient('http://api:3000', 'search-token', fetchFn),
  );
  return kb.invoke({
    type: 'tool_call',
    id: 'toolu_kb',
    name: KB_SEARCH_TOOL_NAME,
    args,
  }) as Promise<ToolMessage>;
}

describe('kb_search', () => {
  it('uses the shared name and description', () => {
    const kb = kbSearchTool(new SearchClient('http://api:3000', 't'));
    expect(kb.name).toBe(KB_SEARCH_TOOL_NAME);
    expect(kb.description).toBe(KB_SEARCH_TOOL_DESCRIPTION);
  });

  it('returns the passages as JSON, clamping max_results', async () => {
    const fetchFn = vi.fn(async () => Response.json(response));
    const message = await run(fetchFn as unknown as typeof fetch, {
      query: 'cancellation fee',
      max_results: 20,
    });
    expect(JSON.parse(message.content as string)).toEqual(response);
    expect(message.artifact).toBeUndefined();
    const [, init] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      query: 'cancellation fee',
      maxResults: 5,
    });
  });

  it('defaults to three passages', async () => {
    const fetchFn = vi.fn(async () => Response.json(response));
    await run(fetchFn as unknown as typeof fetch, { query: 'refunds' });
    const [, init] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
    expect(JSON.parse(init.body as string).maxResults).toBe(3);
  });

  it.each([
    ['a 503', async () => new Response('no', { status: 503 })],
    [
      'a network error',
      async () => Promise.reject(new TypeError('fetch failed')),
    ],
    ['a malformed body', async () => Response.json({ nope: true })],
  ])('falls back on %s', async (_, impl) => {
    const message = await run(vi.fn(impl) as unknown as typeof fetch, {
      query: 'refunds',
    });
    expect(message.content).toBe(KB_UNAVAILABLE);
  });
});
