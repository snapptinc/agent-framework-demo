import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { ChatBedrockConverse } from '@langchain/aws';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Tracer } from '@opentelemetry/api';
import type { Config } from './config.js';
import { LlmUsageSpans } from './llmUsage.js';

export interface Models {
  intake: BaseChatModel;
  planner: BaseChatModel;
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

/**
 * The intake and planning models: Claude on Bedrock Converse. Converse has no
 * `disable_parallel_tool_use`, so `prepareWidget` answers any extra widget call.
 * With a guardrail configured, Bedrock checks each call's input and output and
 * returns its canned message, with stop reason `guardrail_intervened`, on a block.
 * Its trace stays off: `@langchain/aws` copies it into the message's
 * `response_metadata`, which streams to the browser with the unmasked text.
 */
export function buildModels(
  config: Config,
  options: { client?: BedrockRuntimeClient; tracer?: Tracer } = {},
): Models {
  const guardrail =
    config.LANGGRAPH_GUARDRAIL_ID && config.LANGGRAPH_GUARDRAIL_VERSION
      ? {
          guardrailConfig: {
            guardrailIdentifier: config.LANGGRAPH_GUARDRAIL_ID,
            guardrailVersion: config.LANGGRAPH_GUARDRAIL_VERSION,
          },
        }
      : {};
  const model = (name: string): BaseChatModel =>
    new ChatBedrockConverse({
      model: name,
      region: config.LANGGRAPH_BEDROCK_REGION,
      maxTokens: 4096,
      additionalModelRequestFields: { thinking: thinkingFor(name) },
      ...guardrail,
      ...(options.client ? { client: options.client } : {}),
      callbacks: [new LlmUsageSpans(name, options.tracer)],
    });
  return {
    intake: model(config.LANGGRAPH_BEDROCK_INTAKE_MODEL),
    planner: model(config.LANGGRAPH_BEDROCK_PLANNING_MODEL),
  };
}
