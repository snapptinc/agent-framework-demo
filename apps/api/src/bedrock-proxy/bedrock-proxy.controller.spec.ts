import AnthropicBedrock from '@anthropic-ai/bedrock-sdk';
import { APIConnectionError, APIError } from '@anthropic-ai/sdk';
import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { configureApp } from '../app.setup.js';
import {
  BEDROCK_CLIENT,
  forwardedBetas,
  toBedrockParams,
} from './bedrock-proxy.controller.js';
import { BedrockProxyModule } from './bedrock-proxy.module.js';

const TOKEN = 'proxy-token';

type Create = (
  params: Record<string, unknown>,
  options: { signal: AbortSignal },
) => { asResponse: () => Promise<Response> };

function fakeClient(respond: () => Promise<Response>) {
  const create = vi.fn<Create>(() => ({ asResponse: respond }));
  return { client: { messages: { create } }, create };
}

async function app(client: unknown) {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => ({ BEDROCK_PROXY_TOKEN: TOKEN })],
      }),
      BedrockProxyModule,
    ],
  })
    .overrideProvider(BEDROCK_CLIENT)
    .useValue(client)
    .compile();
  const a = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(),
  );
  configureApp(a);
  await a.init();
  await a.getHttpAdapter().getInstance().ready();
  return a;
}

const request = {
  model: 'claude-haiku-5-5',
  max_tokens: 20,
  messages: [{ role: 'user', content: 'Say ok' }],
};

const jsonResponse = (status: number, body: object) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        'content-type': 'application/json',
        'x-amzn-requestid': 'req-123',
      },
    }),
  );

describe('toBedrockParams', () => {
  it('drops sampling params and a body anthropic_beta, and keeps the rest', () => {
    expect(
      toBedrockParams({
        model: 'm',
        max_tokens: 5,
        temperature: 0.2,
        top_p: 0.9,
        top_k: 5,
        anthropic_beta: ['x'],
        tools: [],
        stream: true,
      }),
    ).toEqual({ model: 'm', max_tokens: 5, tools: [], stream: true });
  });
});

describe('forwardedBetas', () => {
  it('keeps only fine-grained tool streaming', () => {
    expect(
      forwardedBetas(
        'prompt-caching-2024-07-31, fine-grained-tool-streaming-2025-05-14,other',
      ),
    ).toEqual(['fine-grained-tool-streaming-2025-05-14']);
  });

  it('returns [] for an empty or missing header', () => {
    expect(forwardedBetas('')).toEqual([]);
    expect(forwardedBetas(undefined)).toEqual([]);
  });
});

describe('BedrockProxyModule', () => {
  afterEach(() => vi.restoreAllMocks());

  it('builds a SigV4 Bedrock client for AWS_REGION and logs the region', async () => {
    const log = vi.fn<(message: unknown) => void>();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(log);
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [() => ({ AWS_REGION: 'us-east-1' })],
        }),
        BedrockProxyModule,
      ],
    }).compile();
    const client = moduleRef.get<AnthropicBedrock>(BEDROCK_CLIENT);
    expect(client).toBeInstanceOf(AnthropicBedrock);
    expect(client.awsRegion).toBe('us-east-1');
    expect(client.apiKey).toBeNull();
    expect(log).toHaveBeenCalledWith(
      'bedrock proxy enabled aws_region=us-east-1',
    );
    await moduleRef.close();
  });
});

describe('POST /api/bedrock/v1/messages', () => {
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

  const post = (payload: object, headers: Record<string, string> = {}) =>
    a!.inject({
      method: 'POST',
      url: '/api/bedrock/v1/messages',
      headers: { 'x-api-key': TOKEN, ...headers },
      payload,
    });

  it('rejects an unknown model with 400 in the Anthropic error shape', async () => {
    const { client, create } = fakeClient(() => jsonResponse(200, {}));
    a = await app(client);
    const res = await post({ ...request, model: 'claude-opus-5-5' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      type: 'error',
      error: { type: 'invalid_request_error' },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a request without the token with 401', async () => {
    const { client } = fakeClient(() => jsonResponse(200, {}));
    a = await app(client);
    const res = await a.inject({
      method: 'POST',
      url: '/api/bedrock/v1/messages',
      payload: request,
    });
    expect(res.statusCode).toBe(401);
  });

  it('maps both models to us. inference profiles and cleans the params', async () => {
    const { client, create } = fakeClient(() => jsonResponse(200, {}));
    a = await app(client);
    await post(
      { ...request, temperature: 0.5 },
      { 'anthropic-beta': 'fine-grained-tool-streaming-2025-05-14,other' },
    );
    await post({ ...request, model: 'claude-sonnet-5-5' });
    expect(create.mock.calls.map(([params]) => params)).toEqual([
      {
        ...request,
        model: 'us.anthropic.claude-haiku-5-5',
        anthropic_beta: ['fine-grained-tool-streaming-2025-05-14'],
      },
      { ...request, model: 'us.anthropic.claude-sonnet-5-5' },
    ]);
    expect(create.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('passes a JSON reply through with its status and request id', async () => {
    const body = { id: 'msg_bdrk_01', content: [{ type: 'text', text: 'ok' }] };
    const { client } = fakeClient(() => jsonResponse(200, body));
    a = await app(client);
    const res = await post(request);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['x-amzn-requestid']).toBe('req-123');
    expect(res.json()).toEqual(body);
  });

  it('streams SSE through unchanged with no-buffering headers', async () => {
    const sse =
      'event: message_start\ndata: {"type":"message_start"}\n\n' +
      'event: message_stop\ndata: {"type":"message_stop"}\n\n';
    const { client } = fakeClient(() =>
      Promise.resolve(
        new Response(sse, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            'x-amzn-requestid': 'req-sse',
          },
        }),
      ),
    );
    a = await app(client);
    const res = await post({ ...request, stream: true });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.headers['cache-control']).toBe('no-cache, no-transform');
    expect(res.headers['x-accel-buffering']).toBe('no');
    expect(res.headers['x-amzn-requestid']).toBe('req-sse');
    expect(res.body).toBe(sse);
  });

  it('logs a stream that fails mid-response', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: ping\n\n'));
        controller.error(new Error('reset'));
      },
    });
    const { client } = fakeClient(() =>
      Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      ),
    );
    a = await app(client);
    await post({ ...request, stream: true }).catch(() => undefined);
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('error_type=bedrock_upstream_error'),
      ),
    );
  });

  it('keeps a Bedrock APIError status and type', async () => {
    const { client } = fakeClient(() =>
      Promise.reject(
        APIError.generate(
          429,
          {
            type: 'error',
            error: { type: 'rate_limit_error', message: 'Too many' },
          },
          undefined,
          new Headers(),
        ),
      ),
    );
    a = await app(client);
    const res = await post(request);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({
      type: 'error',
      error: { type: 'rate_limit_error', message: 'Too many' },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('status=429 model=claude-haiku-5-5'),
    );
  });

  it('keeps a Bedrock 403 status and message and logs the credentials hint', async () => {
    const { client } = fakeClient(() =>
      Promise.reject(
        APIError.generate(
          403,
          { message: 'User is not authorized to perform: bedrock:InvokeModel' },
          undefined,
          new Headers(),
        ),
      ),
    );
    a = await app(client);
    const res = await post(request);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      type: 'error',
      error: {
        type: 'permission_error',
        message: 'User is not authorized to perform: bedrock:InvokeModel',
      },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/status=403 .*hint=.*make aws-refresh/),
    );
  });

  it('returns 401 with the hint when AWS credentials cannot be resolved', async () => {
    const { client } = fakeClient(() =>
      Promise.reject(
        new APIConnectionError({
          message:
            'Failed to resolve AWS credentials from the credential provider chain.',
        }),
      ),
    );
    a = await app(client);
    const res = await post(request);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({
      type: 'error',
      error: {
        type: 'authentication_error',
        message: expect.stringContaining('make aws-refresh'),
      },
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('error_type=aws_credentials_unavailable'),
    );
  });

  it('returns 502 when Bedrock is unreachable', async () => {
    const { client } = fakeClient(() =>
      Promise.reject(new APIConnectionError({ message: 'Connection error.' })),
    );
    a = await app(client);
    const res = await post(request);
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: { type: 'api_error' } });
  });
});
