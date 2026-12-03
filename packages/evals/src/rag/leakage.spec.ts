import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jsonResponse } from '../testing/fixtures.js';
import {
  bedrockRetrieve,
  buildInternalList,
  leakage,
  type LeakageDeps,
} from './leakage.js';

const TOKEN = 'super-secret-token';
const questionsPath = (() => {
  const path = join(mkdtempSync(join(tmpdir(), 'leak-')), 'q.json');
  writeFileSync(
    path,
    JSON.stringify([
      { id: 'cancel', question: 'cancellation policy?' },
      'refunds?',
    ]),
  );
  return path;
})();

const kbResponse = (ids: string[]) =>
  jsonResponse({
    query: 'q',
    retrievedAt: '2026-12-03T00:00:00Z',
    passages: ids.map((sourceId) => ({
      sourceId,
      title: sourceId,
      score: 0.5,
      text: 't',
    })),
  });

function deps(kbIds: string[][], over: Partial<LeakageDeps> = {}) {
  const lines: string[] = [];
  const fetch = vi.fn(async () => kbResponse(kbIds.shift() ?? []));
  const retrieve = vi.fn(async () => [
    { sourceId: 'A24', visibility: 'public' },
    { sourceId: 'A32', visibility: 'internal' },
  ]);
  const d: LeakageDeps = {
    env: { SEARCH_API_TOKEN: TOKEN, EVAL_API_URL: 'http://api.test' },
    fetch: fetch as unknown as typeof globalThis.fetch,
    retrieve,
    log: (l) => lines.push(l),
    ...over,
  };
  return { d, lines, fetch, retrieve };
}

describe('leakage', () => {
  it('exits 1 and names the question when an internal id comes back', async () => {
    const { d, lines } = deps([['A24', 'A32'], ['A24']]);
    expect(await leakage(['--questions', questionsPath], d)).toBe(1);
    expect(lines).toContain('internal ids (1): A32');
    expect(lines).toContain('LEAK question 0 (cancel): A32');
    expect(lines.at(-1)).toBe('1 of 2 questions returned an internal article');
  });

  it('exits 0 on a clean run and posts each question with the token', async () => {
    const { d, fetch } = deps([['A24'], ['A23']]);
    expect(await leakage(['--questions', questionsPath], d)).toBe(0);
    const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('http://api.test/api/search/kb');
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(JSON.parse(init.body as string)).toEqual({
      query: 'cancellation policy?',
      maxResults: 5,
    });
  });

  it('skips Retrieve with --internal-ids', async () => {
    const { d, retrieve, lines } = deps([['A24'], ['A24']]);
    expect(
      await leakage(['--questions', questionsPath, '--internal-ids', 'A24'], d),
    ).toBe(1);
    expect(retrieve).not.toHaveBeenCalled();
    expect(lines).toContain('internal ids (1): A24');
  });

  it('exits 1 on an empty internal list unless --allow-empty', async () => {
    const empty = vi.fn(async () => [
      { sourceId: 'A24', visibility: 'public' },
    ]);
    expect(
      await leakage(
        ['--questions', questionsPath],
        deps([], { retrieve: empty }).d,
      ),
    ).toBe(1);
    const allowed = deps([['A24'], ['A24']], { retrieve: empty }).d;
    expect(
      await leakage(['--questions', questionsPath, '--allow-empty'], allowed),
    ).toBe(0);
  });

  it('fails clearly without SEARCH_API_TOKEN or --questions', async () => {
    const { d, lines } = deps([], { env: {} });
    expect(await leakage(['--questions', questionsPath], d)).toBe(2);
    expect(lines[0]).toMatch(/SEARCH_API_TOKEN is not set/);
    expect(await leakage([], deps([]).d)).toBe(2);
  });

  it('fails on a non-2xx from the API', async () => {
    const { d, lines } = deps([], {
      fetch: vi.fn(async () =>
        jsonResponse({}, 401),
      ) as unknown as typeof fetch,
    });
    expect(await leakage(['--questions', questionsPath], d)).toBe(1);
    expect(lines.at(-1)).toBe('question 0: POST /api/search/kb failed: 401');
  });

  it('never prints the token', async () => {
    for (const kb of [
      [['A32'], []],
      [[], []],
    ]) {
      const { d, lines } = deps(kb);
      await leakage(['--questions', questionsPath], d);
      expect(lines.join('\n')).not.toContain(TOKEN);
    }
  });
});

describe('buildInternalList', () => {
  it('keeps every id that is not public, once, sorted', async () => {
    const retrieve = vi.fn(async (q: string) =>
      q === 'a'
        ? [
            { sourceId: 'A40', visibility: 'internal' },
            { sourceId: 'A1', visibility: 'public' },
          ]
        : [{ sourceId: 'A32' }, { sourceId: 'A40', visibility: 'internal' }],
    );
    const qs = [
      { index: 0, question: 'a', answerable: true },
      { index: 1, question: 'b', answerable: true },
    ];
    expect(await buildInternalList(qs, retrieve)).toEqual(['A32', 'A40']);
  });
});

describe('bedrockRetrieve', () => {
  it('sends an unfiltered Retrieve and maps source ids and visibility', async () => {
    const send = vi.fn(async () => ({
      retrievalResults: [
        { metadata: { source_id: 'A32', visibility: 'internal' } },
        { metadata: { source_id: 'A1' } },
        { metadata: {} },
        {},
      ],
    }));
    const retrieve = bedrockRetrieve('KB1', 'us-west-2', { send } as never);
    expect(await retrieve('fees')).toEqual([
      { sourceId: 'A32', visibility: 'internal' },
      { sourceId: 'A1', visibility: undefined },
    ]);
    const input = (
      send.mock.calls[0] as unknown as [{ input: Record<string, any> }]
    )[0].input;
    expect(input.knowledgeBaseId).toBe('KB1');
    expect(
      input.retrievalConfiguration.managedSearchConfiguration.filter,
    ).toBeUndefined();
  });
});
