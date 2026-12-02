import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { BedrockKbRetriever } from './bedrock-kb.retriever.js';
import { knowledgeRetriever } from './knowledge.module.js';
import {
  KbError,
  offRetriever,
  type KbRetriever,
  type RetrievedPassage,
} from './knowledge.retriever.js';
import { KnowledgeService } from './knowledge.service.js';

const QUERY = 'Cancellation fee for Ada Lovelace';
const KB_ID = 'KBTEST1234';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new SimpleSpanProcessor({ exporter })],
});
trace.setGlobalTracerProvider(provider);

async function finishedSpans() {
  await provider.forceFlush();
  return exporter.getFinishedSpans();
}

const passage = (
  sourceId: string,
  visibility: string | undefined = 'public',
): RetrievedPassage => ({
  sourceId,
  title: `Article ${sourceId}`,
  category: 'bookings',
  score: 0.6,
  text: `Text of ${sourceId}`,
  visibility,
});

function stub(impl?: KbRetriever['retrieve']) {
  const retrieve = vi.fn<KbRetriever['retrieve']>(
    impl ?? (() => Promise.resolve([passage('A24'), passage('A23')])),
  );
  return { enabled: true, retrieve } satisfies KbRetriever;
}

const service = (retriever: KbRetriever) =>
  new KnowledgeService(retriever, new ConfigService({ KB_ID }));

function captureLogs() {
  const lines: { level: string; text: string }[] = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((msg: unknown) => {
      lines.push({ level, text: String(msg) });
    });
  }
  return lines;
}

async function rejection<E>(promise: Promise<unknown>): Promise<E> {
  try {
    await promise;
  } catch (err) {
    return err as E;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => exporter.reset());
afterEach(() => vi.restoreAllMocks());

describe('KnowledgeService', () => {
  it('returns passages without visibility, with the query and a timestamp', async () => {
    captureLogs();
    const retriever = stub();
    const res = await service(retriever).search(
      { query: `  ${QUERY} ` },
      'langgraph',
    );
    expect(res.query).toBe(QUERY);
    expect(new Date(res.retrievedAt).toString()).not.toBe('Invalid Date');
    expect(res.passages.map((p) => p.sourceId)).toEqual(['A24', 'A23']);
    expect(res.passages[0]).not.toHaveProperty('visibility');
    expect(retriever.retrieve).toHaveBeenCalledWith(
      { query: QUERY, maxResults: 3 },
      expect.any(AbortSignal),
    );
  });

  it('rejects a short query with 400 without calling the retriever', async () => {
    captureLogs();
    const retriever = stub();
    const err = await rejection(
      service(retriever).search({ query: 'x' }, 'inkeep'),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(retriever.retrieve).not.toHaveBeenCalled();
  });

  it('returns 503 and logs off when the retriever is off', async () => {
    const lines = captureLogs();
    const err = await rejection(
      service(offRetriever).search({ query: QUERY }, 'parlant'),
    );
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(lines).toEqual([
      {
        level: 'warn',
        text: expect.stringMatching(
          /^kb off client=parlant len=\d+ q=[0-9a-f]{8}$/,
        ),
      },
    ]);
  });

  it('drops passages that are not public and counts them', async () => {
    const lines = captureLogs();
    const retriever = stub(() =>
      Promise.resolve([
        passage('A24'),
        passage('A32', 'internal'),
        { ...passage('A40'), visibility: undefined },
      ]),
    );
    const res = await service(retriever).search({ query: QUERY }, 'inkeep');
    expect(res.passages.map((p) => p.sourceId)).toEqual(['A24']);
    expect(lines.at(-1)?.text).toMatch(
      /^kb ok client=inkeep len=\d+ q=[0-9a-f]{8} passages=1 dropped=2 ms=\d+$/,
    );
  });

  it('never logs the query text', async () => {
    const lines = captureLogs();
    await service(stub()).search({ query: QUERY }, 'inkeep');
    await rejection(service(offRetriever).search({ query: QUERY }, 'inkeep'));
    await rejection(
      service(stub(() => Promise.reject(new KbError('aws_error')))).search(
        { query: QUERY },
        'inkeep',
      ),
    );
    expect(lines.length).toBe(3);
    for (const { text } of lines) {
      expect(text).not.toContain('Lovelace');
      expect(text).not.toContain('Cancellation');
    }
  });

  it('turns a credentials failure into 503 with a fix hint in the log', async () => {
    const lines = captureLogs();
    const retriever = stub(() => Promise.reject(new KbError('credentials')));
    const err = await rejection(
      service(retriever).search({ query: QUERY }, 'langgraph'),
    );
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(lines).toEqual([
      {
        level: 'warn',
        text: expect.stringMatching(
          /^kb error type=credentials client=langgraph len=\d+ q=[0-9a-f]{8} ms=\d+ hint="aws sso login, then make aws-refresh"$/,
        ),
      },
    ]);
  });

  it('logs an unexpected failure as aws_error', async () => {
    const lines = captureLogs();
    const retriever = stub(() => Promise.reject(new Error('boom')));
    await rejection(service(retriever).search({ query: QUERY }, 'inkeep'));
    expect(lines[0].text).toMatch(/^kb error type=aws_error /);
  });

  it('records a kb.retrieve retriever span with ids and scores, never the query', async () => {
    captureLogs();
    const retriever = stub(() =>
      Promise.resolve([passage('A24'), passage('A32', 'internal')]),
    );
    await service(retriever).search({ query: QUERY }, 'parlant');
    const [span] = await finishedSpans();
    expect(span.name).toBe('kb.retrieve');
    expect(span.instrumentationScope.name).toBe('travel-agent-api');
    expect(span.attributes).toMatchObject({
      'openinference.span.kind': 'RETRIEVER',
      'kb.id': KB_ID,
      'kb.client': 'parlant',
      'kb.filter': 'visibility=public',
      'kb.query.length': QUERY.length,
      'kb.results.count': 1,
      'kb.results.dropped': 1,
      'retrieval.documents.0.document.id': 'A24',
      'retrieval.documents.0.document.score': 0.6,
      'retrieval.documents.0.document.metadata': JSON.stringify({
        title: 'Article A24',
        category: 'bookings',
      }),
    });
    expect(span.attributes['kb.query.hash']).toMatch(/^[0-9a-f]{8}$/);
    expect(span.attributes).not.toHaveProperty(
      'retrieval.documents.1.document.id',
    );
    expect(JSON.stringify(span.attributes)).not.toContain('Lovelace');
    expect(JSON.stringify(span.attributes)).not.toContain('Text of');
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it('marks the span as an error with error.type on failure', async () => {
    captureLogs();
    const retriever = stub(() => Promise.reject(new KbError('throttled')));
    await rejection(service(retriever).search({ query: QUERY }, 'inkeep'));
    const [span] = await finishedSpans();
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.attributes['error.type']).toBe('throttled');
  });
});

describe('knowledgeRetriever', () => {
  beforeEach(() => captureLogs());

  it('is off when KB_ID is unset', () => {
    expect(knowledgeRetriever(new ConfigService({}))).toBe(offRetriever);
  });

  it('is Bedrock in the configured region when KB_ID is set', () => {
    const r = knowledgeRetriever(
      new ConfigService({ KB_ID, KB_REGION: 'eu-west-1' }),
    );
    expect(r).toBeInstanceOf(BedrockKbRetriever);
    expect((r as BedrockKbRetriever).kbId).toBe(KB_ID);
    expect((r as BedrockKbRetriever).region).toBe('eu-west-1');
  });

  it('defaults to us-west-2', () => {
    const r = knowledgeRetriever(new ConfigService({ KB_ID }));
    expect((r as BedrockKbRetriever).region).toBe('us-west-2');
  });
});
