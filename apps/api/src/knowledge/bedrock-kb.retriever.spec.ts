import {
  RetrieveCommand,
  type KnowledgeBaseRetrievalResult,
} from '@aws-sdk/client-bedrock-agent-runtime';
import { PASSAGE_MAX_CHARS } from '@travel-agent/shared';
import { BedrockKbRetriever, PUBLIC_ONLY } from './bedrock-kb.retriever.js';
import { KbError } from './knowledge.retriever.js';

const KB_ID = 'KBTEST1234';

function result(
  overrides: Record<string, unknown> = {},
  text = 'Fees apply.',
): KnowledgeBaseRetrievalResult {
  return {
    content: { text, type: 'TEXT' },
    score: 0.64,
    location: {
      type: 'S3',
      s3Location: { uri: 's3://kb-bucket/articles/A24.md' },
    },
    metadata: {
      source_id: 'A24',
      title: 'Cancelling a booking',
      category: 'bookings',
      status: 'active',
      visibility: 'public',
      audience: 'guests',
      effective: 20260301.0,
      'x-amz-bedrock-kb-source-uri': 's3://kb-bucket/articles/A24.md',
      _source_uri: 's3://kb-bucket/articles/A24.md',
      ...overrides,
    },
  };
}

function fakeClient(results: KnowledgeBaseRetrievalResult[] = [result()]) {
  return {
    send: vi.fn(
      (_command: RetrieveCommand, _opts?: { abortSignal?: AbortSignal }) =>
        Promise.resolve({ retrievalResults: results }),
    ),
  };
}

const retriever = (client: ReturnType<typeof fakeClient>) =>
  new BedrockKbRetriever(KB_ID, 'us-west-2', client);

const signal = () => new AbortController().signal;

describe('BedrockKbRetriever', () => {
  it('always sends the public-only filter on managed search', async () => {
    const client = fakeClient();
    await retriever(client).retrieve(
      { query: 'cancellation fee', maxResults: 4 },
      signal(),
    );
    const [command] = client.send.mock.calls[0];
    expect(command).toBeInstanceOf(RetrieveCommand);
    expect(command.input).toEqual({
      knowledgeBaseId: KB_ID,
      retrievalQuery: { text: 'cancellation fee' },
      retrievalConfiguration: {
        managedSearchConfiguration: {
          numberOfResults: 4,
          filter: { equals: { key: 'visibility', value: 'public' } },
        },
      },
    });
    expect(
      command.input.retrievalConfiguration?.vectorSearchConfiguration,
    ).toBeUndefined();
    expect(PUBLIC_ONLY).toEqual({
      equals: { key: 'visibility', value: 'public' },
    });
  });

  it('passes the abort signal to the client', async () => {
    const client = fakeClient();
    const s = signal();
    await retriever(client).retrieve({ query: 'refunds', maxResults: 3 }, s);
    expect(client.send.mock.calls[0][1]).toEqual({ abortSignal: s });
  });

  it('maps metadata to a passage and never copies the source uri', async () => {
    const client = fakeClient();
    const [passage] = await retriever(client).retrieve(
      { query: 'refunds', maxResults: 3 },
      signal(),
    );
    expect(passage).toEqual({
      sourceId: 'A24',
      title: 'Cancelling a booking',
      category: 'bookings',
      effective: '2026-03-01',
      score: 0.64,
      text: 'Fees apply.',
      visibility: 'public',
    });
    expect(JSON.stringify(passage)).not.toContain('s3://');
  });

  it('trims long text and leaves out missing optional fields', async () => {
    const long = 'x'.repeat(PASSAGE_MAX_CHARS + 500);
    const client = fakeClient([
      result({ category: undefined, effective: 'not a date' }, long),
    ]);
    const [passage] = await retriever(client).retrieve(
      { query: 'refunds', maxResults: 3 },
      signal(),
    );
    expect(passage.text).toHaveLength(PASSAGE_MAX_CHARS);
    expect(passage).not.toHaveProperty('category');
    expect(passage).not.toHaveProperty('effective');
  });

  it('skips results with no source id or no text', async () => {
    const client = fakeClient([
      result({ source_id: undefined }),
      { ...result(), content: undefined },
      result({ source_id: 'A23', title: undefined }),
    ]);
    const passages = await retriever(client).retrieve(
      { query: 'refunds', maxResults: 3 },
      signal(),
    );
    expect(passages.map((p) => [p.sourceId, p.title])).toEqual([
      ['A23', 'A23'],
    ]);
  });

  it('reports a result without visibility as undefined, for the service to drop', async () => {
    const client = fakeClient([result({ visibility: undefined })]);
    const [passage] = await retriever(client).retrieve(
      { query: 'refunds', maxResults: 3 },
      signal(),
    );
    expect(passage.visibility).toBeUndefined();
  });

  it.each([
    ['CredentialsProviderError', 'credentials'],
    ['ExpiredTokenException', 'credentials'],
    ['UnrecognizedClientException', 'credentials'],
    ['InvalidSignatureException', 'credentials'],
    ['AccessDeniedException', 'access_denied'],
    ['ThrottlingException', 'throttled'],
    ['ResourceNotFoundException', 'not_found'],
    ['ValidationException', 'validation'],
    ['AbortError', 'timeout'],
    ['TimeoutError', 'timeout'],
    ['InternalServerException', 'aws_error'],
  ])(
    'maps %s to a KbError of type %s, without the AWS message',
    async (name, type) => {
      const err = Object.assign(new Error('secret detail from AWS'), { name });
      const client = { send: vi.fn(() => Promise.reject(err)) };
      const caught = await retriever(client)
        .retrieve({ query: 'refunds', maxResults: 3 }, signal())
        .catch((e: unknown) => e);
      expect(caught).toBeInstanceOf(KbError);
      expect((caught as KbError).type).toBe(type);
      expect((caught as KbError).message).not.toContain('secret detail');
    },
  );

  it('maps any failure after an abort to timeout', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = {
      send: vi.fn(() => Promise.reject(new Error('socket hang up'))),
    };
    const caught = await retriever(client)
      .retrieve({ query: 'refunds', maxResults: 3 }, controller.signal)
      .catch((e: unknown) => e);
    expect((caught as KbError).type).toBe('timeout');
  });
});
