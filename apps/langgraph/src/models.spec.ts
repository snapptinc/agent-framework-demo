import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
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
    expect(thinkingFor('us.anthropic.claude-haiku-5-5')).toEqual({
      type: 'disabled',
    });
  });
});

describe('buildModels', () => {
  it('builds ChatBedrockConverse with the configured ids, region and usage spans, without an Anthropic key', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const models = buildModels(
      loadConfig({
        LANGGRAPH_BEDROCK_REGION: 'us-east-1',
        LANGGRAPH_BEDROCK_INTAKE_MODEL: 'us.anthropic.claude-haiku-5-5',
        LANGGRAPH_BEDROCK_PLANNING_MODEL: 'us.anthropic.claude-sonnet-5-5',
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
    expect(planner.callbacks).toEqual([expect.any(LlmUsageSpans)]);
  });

  it('sends between_tools to Sonnet and disabled to Haiku', () => {
    const models = buildModels(
      loadConfig({
        LANGGRAPH_BEDROCK_INTAKE_MODEL: 'us.anthropic.claude-haiku-5-5',
        LANGGRAPH_BEDROCK_PLANNING_MODEL: 'us.anthropic.claude-sonnet-5-5',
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

  it('passes the guardrail to both models only when one is configured', () => {
    const params = (m: unknown) =>
      (m as ChatBedrockConverse).invocationParams({} as never);
    const off = buildModels(loadConfig({}), { client });
    expect(params(off.planner).guardrailConfig).toBeUndefined();
    const on = buildModels(
      loadConfig({
        LANGGRAPH_GUARDRAIL_ID: 'bb3kw6gm44tq',
        LANGGRAPH_GUARDRAIL_VERSION: '2',
      }),
      { client },
    );
    const expected = {
      guardrailIdentifier: 'bb3kw6gm44tq',
      guardrailVersion: '2',
    };
    expect(params(on.intake).guardrailConfig).toEqual(expected);
    expect(params(on.planner).guardrailConfig).toEqual(expected);
  });
});
