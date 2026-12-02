import { AIMessage } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import { SpanStatusCode, type Tracer } from '@opentelemetry/api';
import { LlmUsageSpans } from './llmUsage.js';

interface FakeSpan {
  name: string;
  attributes: Record<string, unknown>;
  status?: { code: SpanStatusCode };
  ended: boolean;
}

function fakeTracer() {
  const spans: FakeSpan[] = [];
  const tracer = {
    startSpan(name: string, options: { attributes: Record<string, unknown> }) {
      const span: FakeSpan = {
        name,
        attributes: { ...options.attributes },
        ended: false,
      };
      spans.push(span);
      return {
        setAttributes: (a: Record<string, unknown>) =>
          Object.assign(span.attributes, a),
        setAttribute: (k: string, v: unknown) => (span.attributes[k] = v),
        setStatus: (s: { code: SpanStatusCode }) => (span.status = s),
        end: () => (span.ended = true),
      };
    },
  } as unknown as Tracer;
  return { tracer, spans };
}

const result = (message: AIMessage): LLMResult => ({
  generations: [[{ text: '', message } as never]],
});

const MODEL = 'us.anthropic.claude-sonnet-5-5';

describe('LlmUsageSpans', () => {
  it('records input, output and cache usage on one span per call', () => {
    const { tracer, spans } = fakeTracer();
    const handler = new LlmUsageSpans(MODEL, tracer);
    handler.handleChatModelStart({}, [], 'run-1');
    handler.handleLLMEnd(
      result(
        new AIMessage({
          content: 'secret reply',
          usage_metadata: {
            input_tokens: 130,
            output_tokens: 9,
            total_tokens: 139,
            input_token_details: { cache_read: 100, cache_creation: 20 },
          },
        }),
      ),
      'run-1',
    );
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: `chat ${MODEL}`,
      ended: true,
      attributes: {
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'aws.bedrock',
        'gen_ai.request.model': MODEL,
        'gen_ai.response.model': MODEL,
        'gen_ai.usage.input_tokens': 130,
        'gen_ai.usage.output_tokens': 9,
        'gen_ai.usage.cache_read.input_tokens': 100,
        'gen_ai.usage.cache_write.input_tokens': 20,
        'langfuse.observation.type': 'span',
        'openinference.span.kind': 'UNKNOWN',
      },
    });
    expect(JSON.stringify(spans)).not.toContain('secret');
  });

  it('reports no cache as 0', () => {
    const { tracer, spans } = fakeTracer();
    const handler = new LlmUsageSpans(MODEL, tracer);
    handler.handleChatModelStart({}, [], 'run-1');
    handler.handleLLMEnd(
      result(
        new AIMessage({
          content: '',
          usage_metadata: {
            input_tokens: 5,
            output_tokens: 1,
            total_tokens: 6,
          },
        }),
      ),
      'run-1',
    );
    expect(spans[0].attributes).toMatchObject({
      'gen_ai.usage.cache_read.input_tokens': 0,
      'gen_ai.usage.cache_write.input_tokens': 0,
    });
  });

  it('ends the span with an error status and the error name', () => {
    const { tracer, spans } = fakeTracer();
    const handler = new LlmUsageSpans(MODEL, tracer);
    handler.handleChatModelStart({}, [], 'run-1');
    const err = Object.assign(new Error('denied for prompt text'), {
      name: 'AccessDeniedException',
    });
    handler.handleLLMError(err, 'run-1');
    expect(spans[0]).toMatchObject({
      ended: true,
      status: { code: SpanStatusCode.ERROR },
      attributes: { 'error.type': 'AccessDeniedException' },
    });
    expect(spans[0].attributes['gen_ai.usage.input_tokens']).toBeUndefined();
  });

  it('ignores runs it never started', () => {
    const { tracer, spans } = fakeTracer();
    const handler = new LlmUsageSpans(MODEL, tracer);
    handler.handleLLMEnd(result(new AIMessage('x')), 'unknown');
    handler.handleLLMError(new Error('x'), 'unknown');
    expect(spans).toHaveLength(0);
  });
});
