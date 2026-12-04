import { Logger } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { KbRetrieveResponseSchema } from '@travel-agent/shared';
import { configureApp } from '../app.setup.js';
import { KbModule, kbRetriever } from './kb.module.js';
import {
  BedrockKbRetriever,
  KB_RETRIEVER,
  KbRetrieverError,
  offRetriever,
  type KbHit,
  type KbRetriever,
} from './kb.retriever.js';

const TOKEN = 'search-token';
const QUERY = 'refund for Dr Ana Lima';
const visible = {
  status: 'active',
  visibility: 'public',
  audience: ['customer'],
};
const hits: KbHit[] = [
  {
    documentId: 'A14',
    title: 'Refunds',
    text: 'x'.repeat(2000),
    score: 0.9,
    ...visible,
  },
  {
    documentId: 'A32',
    title: 'Refund playbook',
    text: 'INT-SABLE-8844 secret',
    ...visible,
    visibility: 'internal',
  },
  {
    documentId: 'A10',
    title: 'Fees 2025',
    text: 'old',
    ...visible,
    status: 'deprecated',
  },
  {
    documentId: 'A37',
    title: 'Join us',
    text: 'staff page',
    ...visible,
    audience: ['staff'],
  },
];
const stub = (impl: KbRetriever['retrieve']): KbRetriever => ({
  enabled: true,
  retrieve: vi.fn(impl),
});

async function app(env: Record<string, string>, retriever: KbRetriever) {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => env],
      }),
      KbModule,
    ],
  })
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

describe('POST /api/kb/retrieve', () => {
  let a: NestFastifyApplication | undefined;
  let logs: string[];
  beforeEach(() => {
    logs = [];
    for (const level of ['log', 'warn', 'error'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation((m: unknown) => {
        logs.push(String(m));
      });
  });
  afterEach(async () => {
    await a?.close();
    a = undefined;
    vi.restoreAllMocks();
  });

  const post = (payload: object, auth = `Bearer ${TOKEN}`) =>
    a!.inject({
      method: 'POST',
      url: '/api/kb/retrieve',
      headers: auth ? { authorization: auth } : {},
      payload,
    });

  it('returns only guest-visible passages, trimmed, and logs the drop without the query', async () => {
    const retrieve = vi.fn<KbRetriever['retrieve']>(async () => hits);
    a = await app({ SEARCH_API_TOKEN: TOKEN }, { enabled: true, retrieve });
    const res = await post({ query: QUERY });
    expect(res.statusCode).toBe(200);
    const body = KbRetrieveResponseSchema.parse(res.json());
    expect(body.passages.map((p) => p.documentId)).toEqual(['A14']);
    expect(body.passages[0].text).toHaveLength(1500);
    expect(res.body).not.toContain('INT-');
    expect(retrieve).toHaveBeenCalledWith(
      { query: QUERY, maxResults: 4 },
      expect.any(AbortSignal),
    );
    const line = logs.find((l) => l.startsWith('kb ok'));
    expect(line).toMatch(/results=1 dropped=3 /);
    expect(logs.join('\n')).not.toContain('Lima');
    expect(logs.join('\n')).not.toContain('secret');
  });

  it('rejects a missing token with 401 and an unconfigured token with 503', async () => {
    a = await app(
      { SEARCH_API_TOKEN: TOKEN },
      stub(async () => []),
    );
    expect((await post({ query: QUERY }, '')).statusCode).toBe(401);
    await a.close();
    a = await app(
      {},
      stub(async () => []),
    );
    expect((await post({ query: QUERY })).statusCode).toBe(503);
  });

  it('rejects a one-character query with 400', async () => {
    a = await app(
      { SEARCH_API_TOKEN: TOKEN },
      stub(async () => []),
    );
    expect((await post({ query: 'x' })).statusCode).toBe(400);
  });

  it('answers 503 when off, and 503 with only the AWS error name logged on failure', async () => {
    a = await app({ SEARCH_API_TOKEN: TOKEN }, offRetriever);
    expect((await post({ query: QUERY })).statusCode).toBe(503);
    expect(logs.some((l) => l.startsWith('kb off'))).toBe(true);
    await a.close();
    a = await app(
      { SEARCH_API_TOKEN: TOKEN },
      stub(async () => {
        throw new KbRetrieverError('AccessDeniedException');
      }),
    );
    const res = await post({ query: QUERY });
    expect(res.statusCode).toBe(503);
    expect(logs.find((l) => l.startsWith('kb error'))).toMatch(
      /aws_error=AccessDeniedException /,
    );
  });
});

describe('kbRetriever', () => {
  const config = (env: Record<string, string>) =>
    ({ get: (k: string) => env[k] }) as unknown as ConfigService;

  it('is off without KB_ID and on Bedrock with it', () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    expect(kbRetriever(config({}))).toBe(offRetriever);
    expect(kbRetriever(config({ KB_ID: 'BWJBTBFEJV' }))).toBeInstanceOf(
      BedrockKbRetriever,
    );
    vi.restoreAllMocks();
  });
});
