import { Logger } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import {
  KbSearchResponseSchema,
  WebSearchResponseSchema,
} from '@travel-agent/shared';
import { configureApp } from '../app.setup.js';
import {
  KB_RETRIEVER,
  type KbRetriever,
} from '../knowledge/knowledge.retriever.js';
import { SearchModule } from './search.module.js';
import { SEARCH_PROVIDER, type SearchProvider } from './search.provider.js';

const TOKEN = 'search-token';

const kbStub: KbRetriever = {
  enabled: true,
  retrieve: () =>
    Promise.resolve([
      {
        sourceId: 'A24',
        title: 'Cancelling a booking',
        score: 0.6,
        text: 'Fees apply.',
        visibility: 'public',
      },
    ]),
};

async function app(
  env: Record<string, string>,
  provider: SearchProvider,
  retriever: KbRetriever = kbStub,
) {
  const moduleRef = await Test.createTestingModule({
    imports: [
      // Never read the developer's .env: a real key must not reach these tests.
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => env],
      }),
      SearchModule,
    ],
  })
    .overrideProvider(SEARCH_PROVIDER)
    .useValue(provider)
    .overrideProvider(KB_RETRIEVER)
    .useValue(retriever)
    .compile();
  const a = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
  );
  configureApp(a);
  await a.init();
  await a.getHttpAdapter().getInstance().ready();
  return a;
}

const stub: SearchProvider = {
  enabled: true,
  search: () =>
    Promise.resolve({
      results: [{ title: 'A', url: 'https://example.com/a', snippet: 'a' }],
    }),
};

describe('POST /api/search/web', () => {
  let a: NestFastifyApplication | undefined;
  let warn: ReturnType<typeof vi.fn<(message: unknown) => void>>;
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    warn = vi.fn<(message: unknown) => void>();
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(warn);
  });
  afterEach(async () => {
    await a?.close();
    a = undefined;
    vi.restoreAllMocks();
  });

  const post = (payload: object, auth?: string) =>
    a!.inject({
      method: 'POST',
      url: '/api/search/web',
      headers: auth ? { authorization: auth } : {},
      payload,
    });

  it('returns results with the right token', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub);
    const res = await post({ query: 'Lisbon events' }, `Bearer ${TOKEN}`);
    expect(res.statusCode).toBe(200);
    expect(WebSearchResponseSchema.parse(res.json()).results).toHaveLength(1);
  });

  it('tags the search with x-search-client, or unknown', async () => {
    const search = vi.fn<SearchProvider['search']>((req, signal) =>
      stub.search(req, signal),
    );
    a = await app({ SEARCH_API_TOKEN: TOKEN }, { enabled: true, search });
    const send = (query: string, client?: string) =>
      a!.inject({
        method: 'POST',
        url: '/api/search/web',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          ...(client ? { 'x-search-client': client } : {}),
        },
        payload: { query },
      });
    await send('Lisbon one', 'langgraph');
    await send('Lisbon two');
    await send('Lisbon three', 'bogus');
    expect(search.mock.calls.map(([req]) => req.projectId)).toEqual([
      'travel-agent-langgraph',
      'travel-agent-unknown',
      'travel-agent-unknown',
    ]);
  });

  it('rejects a missing or wrong token with 401', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub);
    expect((await post({ query: 'Lisbon' })).statusCode).toBe(401);
    expect((await post({ query: 'Lisbon' }, 'Bearer nope')).statusCode).toBe(
      401,
    );
    expect((await post({ query: 'Lisbon' }, TOKEN)).statusCode).toBe(401);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('status=401'));
  });

  it('fails closed with 503 when the token is not configured', async () => {
    a = await app({}, stub);
    expect((await post({ query: 'Lisbon' }, 'Bearer ')).statusCode).toBe(503);
    expect((await post({ query: 'Lisbon' }, `Bearer x`)).statusCode).toBe(503);
  });

  it('rejects a bad body with 400', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub);
    expect((await post({ query: 'x' }, `Bearer ${TOKEN}`)).statusCode).toBe(
      400,
    );
    expect((await post({}, `Bearer ${TOKEN}`)).statusCode).toBe(400);
  });

  it('returns 503 when the provider is off', async () => {
    a = await app(
      { SEARCH_API_TOKEN: TOKEN },
      { enabled: false, search: () => Promise.reject(new Error('off')) },
    );
    expect(
      (await post({ query: 'Lisbon' }, `Bearer ${TOKEN}`)).statusCode,
    ).toBe(503);
  });
});

describe('POST /api/search/kb', () => {
  let a: NestFastifyApplication | undefined;
  let log: ReturnType<typeof vi.fn<(message: unknown) => void>>;
  beforeEach(() => {
    log = vi.fn<(message: unknown) => void>();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(log);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(async () => {
    await a?.close();
    a = undefined;
    vi.restoreAllMocks();
  });

  const post = (payload: object, headers: Record<string, string> = {}) =>
    a!.inject({ method: 'POST', url: '/api/search/kb', headers, payload });
  const auth = { authorization: `Bearer ${TOKEN}` };

  it('returns passages and tags the call with x-search-client', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub);
    const res = await post(
      { query: 'What is the cancellation policy?' },
      { ...auth, 'x-search-client': 'langgraph' },
    );
    expect(res.statusCode).toBe(200);
    const body = KbSearchResponseSchema.parse(res.json());
    expect(body.passages.map((p) => p.sourceId)).toEqual(['A24']);
    expect(res.json().passages[0]).not.toHaveProperty('visibility');
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^kb ok client=langgraph /),
    );
  });

  it('labels a call without x-search-client as unknown', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub);
    await post({ query: 'Refund rules' }, auth);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/^kb ok client=unknown /),
    );
  });

  it('rejects a missing token with 401 and a short query with 400', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub);
    expect((await post({ query: 'Refund rules' })).statusCode).toBe(401);
    expect((await post({ query: 'x' }, auth)).statusCode).toBe(400);
  });

  it('ignores a filter in the body', async () => {
    const retrieve = vi.fn<KbRetriever['retrieve']>((req, signal) =>
      kbStub.retrieve(req, signal),
    );
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub, {
      enabled: true,
      retrieve,
    });
    await post(
      {
        query: 'Refund rules',
        filter: { equals: { key: 'visibility', value: 'internal' } },
      },
      auth,
    );
    expect(retrieve).toHaveBeenCalledWith(
      { query: 'Refund rules', maxResults: 3 },
      expect.any(AbortSignal),
    );
  });

  it('returns 503 when help article search is off', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, stub, {
      enabled: false,
      retrieve: () => Promise.reject(new Error('off')),
    });
    expect((await post({ query: 'Refund rules' }, auth)).statusCode).toBe(503);
  });
});
