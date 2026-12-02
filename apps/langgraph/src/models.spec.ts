import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatBedrockConverse } from '@langchain/aws';
import { loadConfig } from './config.js';
import { LlmUsageSpans } from './llmUsage.js';
import { buildModels, thinkingFor } from './models.js';

const client = { send: vi.fn() } as unknown as BedrockRuntimeClient;

describe('thinkingFor', () => {
  it('uses between_tools, or disabled on Haiku, which rejects between_tools', () => {
    expect(thinkingFor('us.anthropic.claude-sonnet-5-5')).toEqual({
      type: 'between_tools',
    });
    expect(thinkingFor('claude-sonnet-5-5')).toEqual({ type: 'between_tools' });
    expect(thinkingFor('us.anthropic.claude-haiku-5-5')).toEqual({
      type: 'disabled',
    });
  });
});

describe('buildModels', () => {
  it('builds ChatAnthropic with one widget per message by default', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test');
    const models = buildModels(loadConfig({}));
    vi.unstubAllEnvs();
    expect(models.intake).toBeInstanceOf(ChatAnthropic);
    expect(models.planner).toBeInstanceOf(ChatAnthropic);
    expect(models.intakeToolOptions).toEqual({
      tool_choice: { type: 'auto', disable_parallel_tool_use: true },
    });
  });

  it('builds ChatBedrockConverse with the configured ids and region, without an Anthropic key', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const models = buildModels(
      loadConfig({
        LANGGRAPH_MODEL_PROVIDER: 'bedrock',
        LANGGRAPH_BEDROCK_REGION: 'us-east-1',
        LANGGRAPH_INTAKE_MODEL: 'us.anthropic.claude-haiku-5-5',
        LANGGRAPH_PLANNING_MODEL: 'us.anthropic.claude-sonnet-5-5',
      }),
      { client },
    );
    vi.unstubAllEnvs();
    const intake = models.intake as ChatBedrockConverse;
    const planner = models.planner as ChatBedrockConverse;
    expect(intake).toBeInstanceOf(ChatBedrockConverse);
    expect(planner).toBeInstanceOf(ChatBedrockConverse);
    expect(intake.model).toBe('us.anthropic.claude-haiku-5-5');
    expect(planner.model).toBe('us.anthropic.claude-sonnet-5-5');
    expect(planner.region).toBe('us-east-1');
    expect(planner.client).toBe(client);
    expect(models.intakeToolOptions).toEqual({});
    expect(planner.callbacks).toEqual([expect.any(LlmUsageSpans)]);
  });

  it('attaches no usage span to ChatAnthropic, whose SDK spans are already counted', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test');
    const models = buildModels(loadConfig({}));
    vi.unstubAllEnvs();
    expect(models.planner.callbacks).toBeUndefined();
  });

  it('sends between_tools to Sonnet on Bedrock and disabled to Haiku', () => {
    const models = buildModels(
      loadConfig({
        LANGGRAPH_MODEL_PROVIDER: 'bedrock',
        LANGGRAPH_INTAKE_MODEL: 'us.anthropic.claude-haiku-5-5',
        LANGGRAPH_PLANNING_MODEL: 'us.anthropic.claude-sonnet-5-5',
      }),
      { client },
    );
    const params = (m: unknown) =>
      (m as ChatBedrockConverse).invocationParams({} as never);
    expect(params(models.planner).additionalModelRequestFields).toEqual({
      thinking: { type: 'between_tools' },
    });
    expect(params(models.intake).additionalModelRequestFields).toEqual({
      thinking: { type: 'disabled' },
    });
  });
});
