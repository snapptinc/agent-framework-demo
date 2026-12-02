import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatBedrockConverse } from '@langchain/aws';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Tracer } from '@opentelemetry/api';
import type { Config } from './config.js';
import { LlmUsageSpans } from './llmUsage.js';

export interface Models {
  intake: BaseChatModel;
  planner: BaseChatModel;
  /**
   * Provider-specific options for the intake's widget tools, merged with the
   * cache option. Anthropic gets one widget per message; Converse has no such
   * flag and rejects an object `tool_choice`, so there `prepareWidget` answers
   * any extra call.
   */
  intakeToolOptions: Record<string, unknown>;
}

/**
 * Thinking off, per model. Sonnet 5.5 thinks by default and rejects
 * `{type: 'disabled'}`; `between_tools` is its "off": no thinking before a
 * reply, only short notes between tool calls. Haiku 5.5 rejects
 * `between_tools` and accepts `disabled` (checked on Bedrock, 2026-12-02).
 */
export function thinkingFor(model: string) {
  return { type: /haiku/i.test(model) ? 'disabled' : 'between_tools' };
}

/** The intake and planning models for the configured provider. */
export function buildModels(
  config: Config,
  options: { client?: BedrockRuntimeClient; tracer?: Tracer } = {},
): Models {
  const bedrock = config.LANGGRAPH_MODEL_PROVIDER === 'bedrock';
  const model = (name: string): BaseChatModel => {
    const thinking = thinkingFor(name);
    return bedrock
      ? new ChatBedrockConverse({
          model: name,
          region: config.LANGGRAPH_BEDROCK_REGION,
          maxTokens: 4096,
          ...(thinking ? { additionalModelRequestFields: { thinking } } : {}),
          ...(options.client ? { client: options.client } : {}),
          callbacks: [new LlmUsageSpans(name, options.tracer)],
        })
      : new ChatAnthropic({
          model: name,
          maxTokens: 4096,
          ...(thinking ? { thinking: thinking as never } : {}),
        });
  };
  return {
    intake: model(config.LANGGRAPH_INTAKE_MODEL),
    planner: model(config.LANGGRAPH_PLANNING_MODEL),
    intakeToolOptions: bedrock
      ? {}
      : { tool_choice: { type: 'auto', disable_parallel_tool_use: true } },
  };
}
