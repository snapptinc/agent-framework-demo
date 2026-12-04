import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import type { UsageMetadata } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import {
  SpanKind,
  SpanStatusCode,
  context,
  trace,
  type Span,
  type Tracer,
} from '@opentelemetry/api';

export const LLM_USAGE_SCOPE = 'travel-agent.llm-usage';

/**
 * One span per Bedrock Converse call, carrying the usage LangChain reports, so
 * the release collector's token rule (`alloy.yaml`) can count it. The AWS SDK's
 * own Bedrock span isn't counted: its input excludes cache reads and writes.
 * `gen_ai.usage.input_tokens` includes them, as on the Anthropic SDK spans.
 * Carries no message text. Langfuse and Phoenix are told it's a plain span, so
 * only OpenInference's LLM span for the same call counts there.
 */
export class LlmUsageSpans extends BaseCallbackHandler {
  name = 'llm-usage-spans';
  override awaitHandlers = true;
  private readonly spans = new Map<string, Span>();

  constructor(
    private readonly model: string,
    private readonly tracer: Tracer = trace.getTracer(LLM_USAGE_SCOPE),
  ) {
    super();
  }

  override handleChatModelStart(
    _llm: unknown,
    _messages: unknown,
    runId: string,
  ) {
    this.spans.set(
      runId,
      this.tracer.startSpan(
        `chat ${this.model}`,
        {
          kind: SpanKind.CLIENT,
          attributes: {
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': 'aws.bedrock',
            'gen_ai.request.model': this.model,
            'langfuse.observation.type': 'span',
            'openinference.span.kind': 'UNKNOWN',
          },
        },
        context.active(),
      ),
    );
  }

  override handleLLMEnd(output: LLMResult, runId: string) {
    const span = this.take(runId);
    if (!span) return;
    const generation = output.generations[0]?.[0] as
      { message?: { usage_metadata?: UsageMetadata } } | undefined;
    const usage = generation?.message?.usage_metadata;
    if (usage)
      span.setAttributes({
        'gen_ai.response.model': this.model,
        'gen_ai.usage.input_tokens': usage.input_tokens,
        'gen_ai.usage.output_tokens': usage.output_tokens,
        'gen_ai.usage.cache_read.input_tokens':
          usage.input_token_details?.cache_read ?? 0,
        'gen_ai.usage.cache_write.input_tokens':
          usage.input_token_details?.cache_creation ?? 0,
      });
    span.end();
  }

  override handleLLMError(err: unknown, runId: string) {
    const span = this.take(runId);
    if (!span) return;
    span.setStatus({ code: SpanStatusCode.ERROR });
    span.setAttribute('error.type', err instanceof Error ? err.name : 'error');
    span.end();
  }

  private take(runId: string) {
    const span = this.spans.get(runId);
    this.spans.delete(runId);
    return span;
  }
}
