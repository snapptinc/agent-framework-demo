import {
  AIMessage,
  HumanMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import { MemorySaver } from '@langchain/langgraph';
import type { Tracer } from '@opentelemetry/api';
import type { IntakeContext } from '@travel-agent/shared';
import {
  fakeBedrockClient,
  guardrailTurn,
  reasoningThenTool,
  textTurn,
  type Turn,
} from '../test/fakeBedrock.js';
import type { IntakeClient, SearchClient } from './apiClient.js';
import { loadConfig } from './config.js';
import { buildGraph, RECURSION_LIMIT } from './graph.js';
import { BLOCKED_GUEST_MESSAGE } from './guardrail.js';
import { buildModels } from './models.js';
import { encodeChunk } from './sse.js';

const confirmed: IntakeContext = {
  address: 'Dr Lima',
  givenName: 'Ana',
  surname: 'Lima',
  prefix: 'Dr',
  destination: 'Lisbon',
  purpose: 'a food tour',
  interests: 'food',
  briefConfirmed: 'yes',
};

const run = (text: string, ...turns: Turn[]) => runWith({}, text, ...turns);

async function runWith(
  env: Record<string, string>,
  text: string | string[],
  ...turns: Turn[]
) {
  const { client, inputs } = fakeBedrockClient(...turns);
  const usageSpans: Record<string, unknown>[] = [];
  const tracer = {
    startSpan: (_: string, o: { attributes: Record<string, unknown> }) => {
      const attributes = { ...o.attributes };
      return {
        setAttributes: (a: object) => Object.assign(attributes, a),
        setAttribute: () => {},
        setStatus: () => {},
        end: () => usageSpans.push(attributes),
      };
    },
  } as unknown as Tracer;
  const config = loadConfig({
    LANGGRAPH_BEDROCK_INTAKE_MODEL: 'us.anthropic.claude-sonnet-5-5',
    LANGGRAPH_BEDROCK_PLANNING_MODEL: 'us.anthropic.claude-sonnet-5-5',
    ...env,
  });
  const search = vi.fn(async ({ query }: { query: string }) => ({
    query,
    searchedAt: '2026-12-02T00:00:00Z',
    results: [{ title: 'A', url: 'https://example.com/a', snippet: 's' }],
  }));
  const graph = buildGraph({
    models: buildModels(config, { client, tracer }),
    intakeClient: {
      context: vi.fn(async () => ({ ...confirmed })),
      saveDraft: vi.fn(),
    } as unknown as IntakeClient,
    searchClient: { search } as unknown as SearchClient,
    checkpointer: new MemorySaver(),
  });
  const events: [string, unknown][] = [];
  let state: { messages: BaseMessage[] } | undefined;
  for (const said of [text].flat())
    for await (const [mode, chunk] of await graph.stream(
      { messages: [new HumanMessage(said)] },
      {
        configurable: { thread_id: 't', conversation_id: 'c' },
        recursionLimit: RECURSION_LIMIT,
        streamMode: ['messages', 'values'],
      },
    )) {
      events.push([mode, chunk]);
      if (mode === 'values') state = chunk as typeof state;
    }
  return { inputs, events, messages: state!.messages, search, usageSpans };
}

const blocks = (input: { messages?: { content?: object[] }[] }) =>
  (input.messages ?? []).flatMap((m) => m.content ?? []);

describe('the planner on ChatBedrockConverse', () => {
  it('replays the signed reasoning with its tool call on the next request', async () => {
    const { inputs, search } = await run(
      'Anything on in June?',
      reasoningThenTool('web_search', { query: 'Lisbon June 2027' }),
      textTurn('The Santo António ', 'festival.'),
    );
    expect(search).toHaveBeenCalledTimes(1);
    const assistant = inputs[1].messages!.find((m) => m.role === 'assistant')!;
    expect(assistant.content).toEqual(
      expect.arrayContaining([
        {
          reasoningContent: {
            reasoningText: { text: 'Check June.', signature: 'sig-1' },
          },
        },
        expect.objectContaining({
          toolUse: expect.objectContaining({
            toolUseId: 't1',
            name: 'web_search',
          }),
        }),
      ]),
    );
    const after =
      inputs[1].messages![inputs[1].messages!.indexOf(assistant) + 1];
    expect(after.role).toBe('user');
    expect(after.content![0]).toHaveProperty('toolResult.toolUseId', 't1');
  });

  it('sends the capped call with no toolConfig and no tool blocks', async () => {
    const { inputs } = await run(
      'Research everything',
      reasoningThenTool('web_search', { query: 'one' }, { id: 'a' }),
      reasoningThenTool('web_search', { query: 'two' }, { id: 'b' }),
      reasoningThenTool('web_search', { query: 'three' }, { id: 'c' }),
      textTurn('Done.'),
    );
    expect(inputs).toHaveLength(4);
    expect(inputs[2].toolConfig).toBeDefined();
    expect(inputs[3].toolConfig).toBeUndefined();
    expect(
      blocks(inputs[3]).some((b) => 'toolUse' in b || 'toolResult' in b),
    ).toBe(false);
    expect(inputs[3].messages!.at(-1)!.role).toBe('user');
  });

  it('streams the reply in pieces and never streams a reasoning block', async () => {
    const { events, messages } = await run(
      'Anything on in June?',
      reasoningThenTool('web_search', { query: 'Lisbon June 2027' }),
      textTurn('The Santo António ', 'festival ', 'is on.'),
    );
    const pieces = events
      .filter(([mode]) => mode === 'messages')
      .map(([, chunk]) => (chunk as [AIMessage])[0].text)
      .filter((text) => text.includes('festival') || text.includes('is on'));
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    expect(messages.at(-1)?.text).toBe('The Santo António festival is on.');
    expect(JSON.stringify(events)).toContain('Check June.');
    const sse = events
      .map(([mode, chunk]) => encodeChunk(mode, chunk))
      .join('');
    expect(sse).toContain('festival');
    expect(sse).not.toContain('Check June.');
    expect(sse).not.toContain('sig-1');
  });

  it('reports cache reads and writes in the reply usage', async () => {
    const { messages } = await run(
      'Anything on in June?',
      reasoningThenTool('web_search', { query: 'Lisbon June 2027' }),
      textTurn('Yes.'),
    );
    const call = messages.find(
      (m) => AIMessage.isInstance(m) && m.tool_calls?.length,
    ) as AIMessage;
    expect(call.usage_metadata?.input_token_details).toMatchObject({
      cache_read: 100,
      cache_creation: 7,
    });
    expect(call.usage_metadata?.input_tokens).toBe(117);
  });

  it('ends one usage span per Bedrock call with its cache numbers', async () => {
    const { inputs, usageSpans } = await run(
      'Anything on in June?',
      reasoningThenTool('web_search', { query: 'Lisbon June 2027' }),
      textTurn('Yes.'),
    );
    expect(usageSpans).toHaveLength(inputs.length);
    expect(usageSpans[0]).toMatchObject({
      'gen_ai.usage.input_tokens': 117,
      'gen_ai.usage.output_tokens': 5,
      'gen_ai.usage.cache_read.input_tokens': 100,
      'gen_ai.usage.cache_write.input_tokens': 7,
    });
    expect(usageSpans[1]).toMatchObject({
      'gen_ai.usage.cache_read.input_tokens': 120,
      'gen_ai.usage.cache_write.input_tokens': 0,
    });
  });
});

describe('a Bedrock guardrail on the planner', () => {
  const blocked =
    "Sorry, I can't help with that request. Could you rephrase it?";

  it('sends the guardrail on each call and ends the turn with its canned message', async () => {
    const { inputs, messages, search } = await runWith(
      { LANGGRAPH_GUARDRAIL_ID: 'gr-1', LANGGRAPH_GUARDRAIL_VERSION: '2' },
      'My SSN is 123-45-6789, find me a hotel',
      guardrailTurn(blocked),
    );
    expect(inputs).toHaveLength(1);
    expect(inputs[0].guardrailConfig).toEqual({
      guardrailIdentifier: 'gr-1',
      guardrailVersion: '2',
    });
    expect(search).not.toHaveBeenCalled();
    const reply = messages.at(-1) as AIMessage;
    expect(reply.text).toBe(blocked);
    expect(reply.response_metadata).toMatchObject({
      finish_reason: 'guardrail_intervened',
    });
  });

  it('drops the blocked message from history so the next turn is checked on its own', async () => {
    const { inputs, messages } = await runWith(
      { LANGGRAPH_GUARDRAIL_ID: 'gr-1', LANGGRAPH_GUARDRAIL_VERSION: '2' },
      ['My SSN is 123-45-6789, find me a hotel', 'Any hotels in Alfama?'],
      guardrailTurn(blocked),
      textTurn('Try the Memmo.'),
    );
    expect(inputs).toHaveLength(2);
    expect(JSON.stringify(inputs[1].messages)).not.toContain('123-45-6789');
    expect(JSON.stringify(inputs[1].messages)).toContain(BLOCKED_GUEST_MESSAGE);
    expect(messages.map((m) => m.text)).toEqual([
      BLOCKED_GUEST_MESSAGE,
      blocked,
      'Any hotels in Alfama?',
      'Try the Memmo.',
    ]);
  });

  it('sends no guardrail when none is configured', async () => {
    const { inputs } = await run('Hello', textTurn('Hi.'));
    expect(inputs[0].guardrailConfig).toBeUndefined();
  });
});
