import { Logger } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  KB_SEARCH_TOOL_DESCRIPTION,
  KbSearchResponseSchema,
  WEB_SEARCH_TOOL_DESCRIPTION,
  WebSearchResponseSchema,
} from '@travel-agent/shared';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import {
  KB_RETRIEVER,
  type KbRetriever,
} from '../src/knowledge/knowledge.retriever.js';
import {
  SEARCH_PROVIDER,
  type SearchProvider,
} from '../src/search/search.provider.js';

const TOKEN = 'e2e-search-token';

describe('MCP /api/mcp (e2e)', () => {
  let app: NestFastifyApplication;
  let url: URL;
  const provider = {
    enabled: true,
    search: vi.fn<SearchProvider['search']>(() =>
      Promise.resolve({
        results: [
          { title: 'Festas', url: 'https://example.com/festas', snippet: 'June' },
        ],
      }),
    ),
  };

  const retriever = {
    enabled: true,
    retrieve: vi.fn<KbRetriever['retrieve']>(() =>
      Promise.resolve([
        {
          sourceId: 'A24',
          title: 'Cancelling a booking',
          score: 0.64,
          text: 'Fees apply.',
          visibility: 'public',
        },
        {
          sourceId: 'A32',
          title: 'Internal notes',
          score: 0.6,
          text: 'Internal.',
          visibility: 'internal',
        },
      ]),
    ),
  };

  beforeAll(async () => {
    // Set before compiling, so ConfigService sees it whatever the local .env holds.
    process.env.SEARCH_API_TOKEN = TOKEN;
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SEARCH_PROVIDER)
      .useValue(provider)
      .overrideProvider(KB_RETRIEVER)
      .useValue(retriever)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    configureApp(app);
    // The SDK client makes real HTTP requests, so app.inject isn't enough.
    await app.listen(0, '127.0.0.1');
    url = new URL('/api/mcp', await app.getUrl());
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  async function connect(token?: string, headers: Record<string, string> = {}) {
    const client = new Client({ name: 'e2e', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: {
          headers: token
            ? { ...headers, authorization: `Bearer ${token}` }
            : headers,
        },
      }),
    );
    return client;
  }

  it('lists web_search and kb_search with the shared descriptions', async () => {
    const client = await connect(TOKEN);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['web_search', 'kb_search']);
    expect(tools[0].description).toBe(WEB_SEARCH_TOOL_DESCRIPTION);
    expect(tools[0].inputSchema.properties).toHaveProperty('query');
    expect(tools[1].description).toBe(KB_SEARCH_TOOL_DESCRIPTION);
    await client.close();
  });

  it('gives kb_search no way to set a filter', async () => {
    const client = await connect(TOKEN);
    const { tools } = await client.listTools();
    const kb = tools.find((t) => t.name === 'kb_search')!;
    expect(Object.keys(kb.inputSchema.properties ?? {}).sort()).toEqual([
      'maxResults',
      'query',
    ]);
    await client.close();
  });

  it('returns public passages from kb_search', async () => {
    const client = await connect(TOKEN);
    const result = await client.callTool({
      name: 'kb_search',
      arguments: { query: 'What is the cancellation policy?' },
    });
    expect(result.isError).toBeFalsy();
    const [content] = result.content as { type: string; text: string }[];
    const response = KbSearchResponseSchema.parse(JSON.parse(content.text));
    expect(response.passages.map((p) => p.sourceId)).toEqual(['A24']);
    expect(content.text).not.toContain('A32');
    expect(content.text).not.toContain('visibility');
    expect(retriever.retrieve).toHaveBeenCalledWith(
      { query: 'What is the cancellation policy?', maxResults: 3 },
      expect.any(AbortSignal),
    );
    await client.close();
  });

  it('returns isError with the fallback when the KB fails', async () => {
    retriever.retrieve.mockRejectedValueOnce(new Error('boom'));
    const client = await connect(TOKEN);
    const result = await client.callTool({
      name: 'kb_search',
      arguments: { query: 'Refund rules' },
    });
    expect(result.isError).toBe(true);
    const [content] = result.content as { type: string; text: string }[];
    expect(content.text).toBe(
      "Our help articles are unavailable right now. Don't guess our policies: tell the guest you can't check right now and suggest they confirm with our team.",
    );
    await client.close();
  });

  it('returns isError for an invalid kb_search query', async () => {
    const client = await connect(TOKEN);
    const result = await client.callTool({
      name: 'kb_search',
      arguments: { query: 'x' },
    });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it('returns a parseable WebSearchResponse from callTool', async () => {
    const client = await connect(TOKEN);
    const result = await client.callTool({
      name: 'web_search',
      arguments: { query: 'Lisbon events June 2027' },
    });
    expect(result.isError).toBeFalsy();
    const [content] = result.content as { type: string; text: string }[];
    const response = WebSearchResponseSchema.parse(JSON.parse(content.text));
    expect(response.results[0].url).toBe('https://example.com/festas');
    expect(provider.search).toHaveBeenCalledWith(
      {
        query: 'Lisbon events June 2027',
        maxResults: 5,
        projectId: 'travel-agent-inkeep',
      },
      expect.any(AbortSignal),
    );
    await client.close();
  });

  it.each([
    ['no header', {}, 'inkeep'],
    ['an invalid header', { 'x-search-client': 'someone-else' }, 'inkeep'],
    ['x-search-client: parlant', { 'x-search-client': 'parlant' }, 'parlant'],
  ])('tags the search by caller with %s', async (_, headers, expected) => {
    provider.search.mockClear();
    const client = await connect(TOKEN, headers);
    // A unique query per case, so the per-client cache can't answer it.
    await client.callTool({
      name: 'web_search',
      arguments: { query: `Porto events ${expected} ${_}` },
    });
    expect(provider.search).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: `travel-agent-${expected}` }),
      expect.any(AbortSignal),
    );
    await client.close();
  });

  it('returns isError, not a failure, when the provider fails', async () => {
    provider.search.mockRejectedValueOnce(new Error('boom'));
    const client = await connect(TOKEN);
    const result = await client.callTool({
      name: 'web_search',
      arguments: { query: 'Porto wine cellars opening hours' },
    });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it('rejects a client without the token', async () => {
    await expect(connect()).rejects.toThrow(/401/);
    await expect(connect('wrong')).rejects.toThrow(/401/);
  });

  it('answers GET with 405', async () => {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(405);
  });
});
