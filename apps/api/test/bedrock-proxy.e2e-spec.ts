import { Logger } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { BEDROCK_CLIENT } from '../src/bedrock-proxy/bedrock-proxy.controller.js';

const TOKEN = vi.hoisted(() => {
  process.env.BEDROCK_PROXY_TOKEN = 'e2e-proxy-token';
  return process.env.BEDROCK_PROXY_TOKEN;
});

const request = {
  model: 'claude-haiku-5-5',
  max_tokens: 20,
  stream: true,
  messages: [{ role: 'user', content: 'Say ok' }],
};

describe('Bedrock proxy (e2e)', () => {
  let app: NestFastifyApplication | undefined;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    vi.restoreAllMocks();
  });

  async function start(client: unknown = {}) {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(BEDROCK_CLIENT)
      .useValue(client)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    return new URL('/api/bedrock/v1/messages', await app.getUrl());
  }

  const post = (
    url: URL,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(request),
      signal,
    });

  it('rejects a request without the token with 401', async () => {
    const url = await start();
    expect((await post(url, {})).status).toBe(401);
  });

  it('aborts the Bedrock call when the client disconnects', async () => {
    let upstreamSignal: AbortSignal | undefined;
    let called!: () => void;
    const started = new Promise<void>((resolve) => (called = resolve));
    const client = {
      messages: {
        create: (_params: unknown, options: { signal: AbortSignal }) => ({
          asResponse: () => {
            upstreamSignal = options.signal;
            called();
            return new Promise<Response>((_resolve, reject) =>
              options.signal.addEventListener('abort', () =>
                reject(new Error('aborted')),
              ),
            );
          },
        }),
      },
    };
    const url = await start(client);
    const abort = new AbortController();
    const pending = post(url, { 'x-api-key': TOKEN }, abort.signal).catch(
      () => undefined,
    );
    await started;
    abort.abort();
    await pending;
    await vi.waitFor(() => expect(upstreamSignal?.aborted).toBe(true));
  });
});
