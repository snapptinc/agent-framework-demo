import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { Command, MemorySaver } from '@langchain/langgraph';
import type { IntakeContext } from '@travel-agent/shared';
import type { IntakeClient, SearchClient } from './apiClient.js';
import { loadConfig } from './config.js';
import { buildGraph, RECURSION_LIMIT } from './graph.js';
import { buildModels } from './models.js';

/**
 * Real model calls through the real graph, with the API stubbed. Opt in with
 * `LIVE_PROVIDER=bedrock AWS_PROFILE=workload-dev npx vitest run src/graphLive.spec.ts`,
 * or `LIVE_PROVIDER=anthropic` with `ANTHROPIC_API_KEY` set.
 */
const provider = process.env.LIVE_PROVIDER;
const models =
  provider === 'bedrock'
    ? {
        intake: 'us.anthropic.claude-haiku-5-5',
        planning: 'us.anthropic.claude-sonnet-5-5',
      }
    : { intake: 'claude-haiku-5-5', planning: 'claude-sonnet-5-5' };

const intake: IntakeContext = {
  address: 'Dr Lima',
  givenName: 'Ana',
  surname: 'Lima',
  prefix: 'Dr',
  destination: 'Lisbon',
  purpose: 'a food tour',
  interests: '',
  briefConfirmed: 'no',
};

function setup(record: IntakeContext) {
  const search = vi.fn(async ({ query }: { query: string }) => ({
    query,
    searchedAt: '2026-12-02T00:00:00Z',
    results: [
      {
        title: `About ${query}`,
        url: 'https://example.com/a',
        snippet:
          'The Santo António festival fills Alfama with grilled sardines in June.',
      },
    ],
  }));
  const graph = buildGraph({
    models: buildModels(
      loadConfig({
        LANGGRAPH_MODEL_PROVIDER: provider,
        LANGGRAPH_INTAKE_MODEL: models.intake,
        LANGGRAPH_PLANNING_MODEL: models.planning,
      }),
    ),
    intakeClient: {
      context: vi.fn(async () => ({ ...record })),
      saveDraft: vi.fn(),
    } as unknown as IntakeClient,
    searchClient: { search } as unknown as SearchClient,
    checkpointer: new MemorySaver(),
  });
  const config = {
    configurable: { thread_id: 'live', conversation_id: 'live' },
    recursionLimit: RECURSION_LIMIT,
  };
  return { graph, config, search };
}

describe.skipIf(!provider)(`live graph on ${provider}`, () => {
  it('runs a Haiku intake turn and resumes a widget answer', async () => {
    const { graph, config } = setup(intake);
    await graph.invoke(
      {
        messages: [
          new HumanMessage(
            'Lisbon, for a food tour. What interests could I add?',
          ),
        ],
      },
      config,
    );
    const paused = (await graph.getState(config)).tasks.some(
      (t) => t.interrupts.length,
    );
    if (paused) {
      const result = await graph.invoke(
        new Command({
          resume: { type: 'interests', labels: ['Food & drink'] },
        }),
        config,
      );
      expect(AIMessage.isInstance(result.messages.at(-1))).toBe(true);
    }
    console.log(`intake paused on a widget: ${paused}`);
  }, 120_000);

  it('runs the Sonnet planner through three searches and a capped reply', async () => {
    const { graph, config, search } = setup({
      ...intake,
      interests: 'food',
      briefConfirmed: 'yes',
    });
    const result = await graph.invoke(
      {
        messages: [
          new HumanMessage(
            'Please run three separate web searches before answering: Lisbon events in June 2027, Lisbon food markets opening hours, and the Lisbon tram 28 schedule. Then a fourth on Sintra day trips.',
          ),
        ],
      },
      config,
    );
    const last = result.messages.at(-1) as AIMessage;
    console.log(
      `searches: ${search.mock.calls.length}; tool results: ${
        result.messages.filter((m) => ToolMessage.isInstance(m)).length
      }; reply: ${last.text.slice(0, 160)}`,
    );
    expect(search.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(last.tool_calls ?? []).toEqual([]);
    expect(last.text.length).toBeGreaterThan(0);
    expect(last.text).not.toContain('[Earlier lookup');
  }, 180_000);
});
