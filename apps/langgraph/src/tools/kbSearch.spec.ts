import { ToolMessage } from '@langchain/core/messages';
import { KbClient } from '../apiClient.js';
import { WITHHELD, type RetrievedTextGuard } from '../guardrail.js';
import { KB_NO_MATCH, KB_UNAVAILABLE, kbSearchTool } from './kbSearch.js';

const passages = [
  { documentId: 'A06', title: 'Planning fee', text: 'The fee is $250.' },
  { documentId: 'A08', title: 'Deposits', text: '20% deposit.' },
];

function call(fetchFn: unknown, guard?: RetrievedTextGuard) {
  const writer = vi.fn();
  const kb = kbSearchTool(
    new KbClient('http://api:3000', 'search-token', fetchFn as typeof fetch),
    guard,
  );
  const run = () =>
    kb.invoke(
      {
        type: 'tool_call',
        id: 'toolu_1',
        name: 'kb_search',
        args: { query: 'planning fee' },
      },
      { writer } as never,
    ) as Promise<ToolMessage>;
  return { run, writer };
}

describe('kb_search', () => {
  it('withholds the passages and their ids when the guard blocks them', async () => {
    const check = vi.fn(async () => WITHHELD);
    const { run, writer } = call(
      vi.fn(async () => Response.json({ passages })),
      { check },
    );
    const message = await run();
    expect(check).toHaveBeenCalledWith(
      expect.stringContaining('### Planning fee (A06)'),
      'kb_search',
    );
    expect(message.content).toBe(WITHHELD);
    expect(message.artifact).toEqual({
      kb: { query: 'planning fee', documentIds: [] },
    });
    expect(writer).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'done', documentIds: [] }),
    );
  });

  it("doesn't call the guard when nothing matched", async () => {
    const check = vi.fn(async (text: string) => text);
    const { run } = call(
      vi.fn(async () => Response.json({ passages: [] })),
      { check },
    );
    expect((await run()).content).toBe(KB_NO_MATCH);
    expect(check).not.toHaveBeenCalled();
  });

  it('returns titled passages and reports the article ids', async () => {
    const { run, writer } = call(
      vi.fn(async () => Response.json({ passages })),
    );
    const message = await run();
    expect(message.content).toBe(
      '### Planning fee (A06)\nThe fee is $250.\n\n### Deposits (A08)\n20% deposit.',
    );
    expect(message.artifact).toEqual({
      kb: { query: 'planning fee', documentIds: ['A06', 'A08'] },
    });
    expect(writer).toHaveBeenCalledExactlyOnceWith({
      type: 'kb-search',
      mode: 'tool',
      state: 'done',
      documentIds: ['A06', 'A08'],
    });
  });

  it('says so when nothing matched', async () => {
    const { run } = call(vi.fn(async () => Response.json({ passages: [] })));
    expect((await run()).content).toBe(KB_NO_MATCH);
  });

  it('falls back without throwing when the API fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { run, writer } = call(
      vi.fn(async () => new Response('', { status: 503 })),
    );
    const message = await run();
    expect(message.content).toBe(KB_UNAVAILABLE);
    expect(message.artifact).toEqual({
      kb: { query: 'planning fee', documentIds: [], error: true },
    });
    expect(writer).toHaveBeenCalledWith({
      type: 'kb-search',
      mode: 'tool',
      state: 'error',
    });
    vi.restoreAllMocks();
  });
});
