import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { Command, MemorySaver } from '@langchain/langgraph';
import {
  BRIEF_CONFIRMED_MESSAGE,
  type IntakeContext,
} from '@travel-agent/shared';
import { FakeChatModel, callTool } from '../test/fakeModel.js';
import type { IntakeClient, KbClient, SearchClient } from './apiClient.js';
import {
  buildGraph,
  CACHE,
  NOT_SHOWN,
  RECURSION_LIMIT,
  withWidgetLine,
  type KbMode,
} from './graph.js';
import { WITHHELD, type RetrievedTextGuard } from './guardrail.js';
import { CANCELLED_RESULT, SEARCH_LIMIT_NOTE } from './history.js';
import { INTAKE_FALLBACK_LINE, WIDGET_LINES } from './prompts.js';

const baseIntake: IntakeContext = {
  address: 'Dr Lima',
  givenName: 'Ana',
  surname: 'Lima',
  prefix: 'Dr',
  destination: '',
  purpose: '',
  interests: '',
  briefConfirmed: 'no',
};

function setup({
  kbMode = 'off',
  guard,
}: { kbMode?: KbMode; guard?: RetrievedTextGuard } = {}) {
  const intake = { ...baseIntake };
  const drafts: unknown[] = [];
  const intakeClient = {
    context: vi.fn(async () => ({ ...intake })),
    saveDraft: vi.fn(
      async (_: string, brief: unknown) => void drafts.push(brief),
    ),
  } as unknown as IntakeClient;
  const search = vi.fn(async ({ query }: { query: string }) => ({
    query,
    searchedAt: '2026-11-22T00:00:00Z',
    results: [{ title: 'A', url: 'https://example.com/a', snippet: 's' }],
  }));
  const searchClient = { search } as unknown as SearchClient;
  const retrieve = vi.fn<KbClient['retrieve']>(async () => ({
    passages: [
      { documentId: 'A06', title: 'Planning fee', text: 'The fee is $250.' },
    ],
  }));
  const kbClient = { retrieve } as unknown as KbClient;
  const intakeModel = new FakeChatModel();
  const plannerModel = new FakeChatModel();
  const graph = buildGraph({
    models: { intake: intakeModel, planner: plannerModel },
    intakeClient,
    searchClient,
    kb: { client: kbClient, mode: kbMode },
    guard,
    checkpointer: new MemorySaver(),
  });
  const config = {
    configurable: { thread_id: 'thread-1', conversation_id: 'conv-1' },
    recursionLimit: RECURSION_LIMIT,
  };
  const run = (input: unknown, signal?: AbortSignal) =>
    graph.invoke(input as never, { ...config, signal });
  const say = (text: string, signal?: AbortSignal) =>
    run({ messages: [new HumanMessage(text)] }, signal);
  const state = () => graph.getState(config);
  return {
    intake,
    drafts,
    intakeModel,
    plannerModel,
    graph,
    run,
    say,
    state,
    search,
    retrieve,
  };
}

const brief = { destination: 'Lisbon', purpose: 'a food tour', interests: [] };

describe('the graph', () => {
  it('routes an unconfirmed intake to the intake model', async () => {
    const t = setup();
    t.intakeModel.push(new AIMessage('And what brings you to Lisbon?'));
    await t.say('Lisbon');
    expect(t.intakeModel.calls).toHaveLength(1);
    expect(t.plannerModel.calls).toHaveLength(0);
    expect(t.intakeModel.calls[0].tools).toEqual([
      'suggest_interests',
      'present_brief',
    ]);
    expect(t.intakeModel.calls[0].options).toEqual(CACHE);
  });

  it('routes a confirmed intake to the planner', async () => {
    const t = setup();
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(new AIMessage('Here is a plan.'));
    await t.say('Plan it');
    expect(t.plannerModel.calls).toHaveLength(1);
    expect(t.intakeModel.calls).toHaveLength(0);
  });

  it('pauses on an interest picker and resumes with the answer', async () => {
    const t = setup();
    t.intakeModel.push(
      callTool(
        'suggest_interests',
        { destination: 'Lisbon', extras: ['Fado music'] },
        'w1',
      ),
    );
    await t.say('A getaway with my partner');
    const paused = await t.state();
    expect(paused.next).toEqual(['awaitGuest']);
    const value = paused.tasks[0].interrupts[0].value as {
      widget: { name: string };
    };
    expect(value.widget.name).toBe('InterestPicker');
    expect(paused.values.widgets.w1.name).toBe('InterestPicker');

    t.intakeModel.push(callTool('present_brief', brief, 'w2'));
    await t.run(
      new Command({ resume: { type: 'interests', labels: ['Food & drink'] } }),
    );
    const answer = t.intakeModel.calls[1].messages.find(
      (m) => ToolMessage.isInstance(m) && m.tool_call_id === 'w1',
    );
    expect(answer?.content).toBe('The guest picked: Food & drink.');
    expect((await t.state()).next).toEqual(['awaitGuest']);
  });

  it('saves the brief draft at most twice per resume cycle', async () => {
    const t = setup();
    t.intakeModel.push(callTool('present_brief', brief, 'w1'));
    await t.say('A food tour');
    expect(t.drafts.length).toBeGreaterThanOrEqual(1);
    expect(t.drafts.length).toBeLessThanOrEqual(2);
    expect(t.drafts[0]).toEqual(brief);
  });

  it('hands off to the planner in the same run once the guest confirms', async () => {
    const t = setup();
    t.intakeModel.push(callTool('present_brief', brief, 'w1'));
    await t.say('A food tour');
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(
      new AIMessage("Wonderful. Let's start planning your trip."),
    );
    const result = await t.run(new Command({ resume: { type: 'confirm' } }));
    expect(t.plannerModel.calls).toHaveLength(1);
    expect(result.messages.at(-1)?.content).toContain('start planning');
  });

  it('treats an answer that does not fit the widget as a reply', async () => {
    const t = setup();
    t.intakeModel.push(callTool('present_brief', brief, 'w1'));
    await t.say('A food tour');
    t.intakeModel.push(new AIMessage('Noted.'));
    await t.run(
      new Command({ resume: { type: 'interests', labels: ['Beaches'] } }),
    );
    const answer = t.intakeModel.calls[1].messages.find(
      (m) => ToolMessage.isInstance(m) && m.tool_call_id === 'w1',
    );
    expect(answer?.content).toBe(
      "The guest answered in their own words: I'd like the trip to focus on: Beaches.",
    );
  });

  it('does not show an invalid brief, and asks the model again', async () => {
    const t = setup();
    t.intakeModel.push(
      callTool(
        'present_brief',
        { destination: 'Lisbon', purpose: '<UNKNOWN>' },
        'w1',
      ),
      new AIMessage('What brings you to Lisbon?'),
    );
    await t.say('Lisbon');
    expect((await t.state()).next).toEqual([]);
    const result = t.intakeModel.calls[1].messages.find(
      (m) => ToolMessage.isInstance(m) && m.tool_call_id === 'w1',
    );
    expect(result?.content).toBe(NOT_SHOWN);
    expect(t.drafts).toHaveLength(0);
  });

  it('gives up after two invalid widgets in a row', async () => {
    const t = setup();
    const bad = { destination: 'Lisbon', purpose: 'tbd' };
    t.intakeModel.push(
      callTool('present_brief', bad),
      callTool('present_brief', bad),
    );
    const result = await t.say('Lisbon');
    expect(t.intakeModel.calls).toHaveLength(2);
    expect(result.messages.at(-1)?.content).toBe(INTAKE_FALLBACK_LINE);
  });

  it('searches, then answers', async () => {
    const t = setup();
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(
      callTool('web_search', { query: 'Lisbon events June 2027' }),
      new AIMessage('The Santo António festival.'),
    );
    await t.say('Anything on in June?');
    expect(t.search).toHaveBeenCalledTimes(1);
    expect(t.plannerModel.calls[0].options).toEqual(CACHE);
  });

  it('stops offering search after three in one reply', async () => {
    const t = setup();
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(
      callTool('web_search', { query: 'one' }),
      callTool('web_search', { query: 'two' }),
      callTool('web_search', { query: 'three' }),
      new AIMessage('Done.'),
    );
    await t.say('Research everything');
    expect(t.plannerModel.calls).toHaveLength(4);
    const capped = t.plannerModel.calls[3];
    expect(capped.tools).toEqual([]);
    expect(capped.options).toEqual(CACHE);
    expect(capped.messages.some((m) => ToolMessage.isInstance(m))).toBe(false);
    expect(
      capped.messages.some(
        (m) => AIMessage.isInstance(m) && m.tool_calls?.length,
      ),
    ).toBe(false);
    expect(capped.messages.at(-1)?.text).toContain(SEARCH_LIMIT_NOTE);
  });

  it('recovers from a Stop during a search: the cancelled call is answered in place', async () => {
    const t = setup();
    t.intake.briefConfirmed = 'yes';
    const abort = new AbortController();
    t.plannerModel.push(callTool('web_search', { query: 'slow' }, 's1'));
    t.search.mockImplementationOnce(async () => {
      abort.abort();
      await new Promise((r) => setTimeout(r, 20));
      throw new Error('aborted');
    });
    await expect(t.say('Anything on?', abort.signal)).rejects.toThrow();

    t.plannerModel.push(new AIMessage('Here you go.'));
    await t.say('Never mind, just plan it');
    const sent = t.plannerModel.calls.at(-1)!.messages;
    const callIndex = sent.findIndex(
      (m) => AIMessage.isInstance(m) && m.tool_calls?.[0]?.id === 's1',
    );
    expect(callIndex).toBeGreaterThan(-1);
    const next = sent[callIndex + 1] as ToolMessage;
    expect(ToolMessage.isInstance(next) && next.content).toBe(CANCELLED_RESULT);
    expect(sent.at(-1)?.content).toBe('Never mind, just plan it');
  });
});

describe('the graph with the knowledge base', () => {
  const systemText = (t: ReturnType<typeof setup>, i = 0) =>
    t.plannerModel.calls[i].messages[0].text;

  it('off: binds only web_search and never calls the knowledge base', async () => {
    const t = setup();
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(new AIMessage('Hello.'));
    await t.say('What is the planning fee?');
    expect(t.plannerModel.calls[0].tools).toEqual(['web_search']);
    expect(t.retrieve).not.toHaveBeenCalled();
    expect(systemText(t)).not.toContain('help articles');
  });

  it('tool: binds kb_search, runs it through the search node and back to the planner', async () => {
    const t = setup({ kbMode: 'tool' });
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(
      callTool('kb_search', { query: 'planning fee' }),
      new AIMessage('The planning fee is $250.'),
    );
    const result = await t.say('What is the planning fee?');
    expect(t.plannerModel.calls[0].tools).toEqual(['web_search', 'kb_search']);
    expect(t.retrieve).toHaveBeenCalledWith({
      query: 'planning fee',
      maxResults: 4,
    });
    const toolResult = result.messages.find(
      (m: unknown) => ToolMessage.isInstance(m) && m.name === 'kb_search',
    ) as ToolMessage;
    expect(toolResult.content).toContain('### Planning fee (A06)');
    expect(systemText(t)).toContain('with the kb_search tool');
    expect(result.messages.at(-1)?.text).toBe('The planning fee is $250.');
  });

  it('tool: counts kb_search and web_search together toward the cap', async () => {
    const t = setup({ kbMode: 'tool' });
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(
      callTool('kb_search', { query: 'fee' }),
      callTool('web_search', { query: 'Lisbon June' }),
      callTool('kb_search', { query: 'deposit' }),
      new AIMessage('Done.'),
    );
    await t.say('Fees, events and deposits?');
    expect(t.plannerModel.calls).toHaveLength(4);
    expect(t.plannerModel.calls[3].tools).toEqual([]);
  });

  it('off: intake has only the widgets', async () => {
    const t = setup();
    t.intakeModel.push(new AIMessage('Where to?'));
    await t.say('Do you charge a booking fee?');
    expect(t.intakeModel.calls[0].tools).toEqual([
      'suggest_interests',
      'present_brief',
    ]);
    expect(t.intakeModel.calls[0].messages[0].text).not.toContain('kb_search');
  });

  it('tool: intake searches the help articles, then answers and carries on', async () => {
    const t = setup({ kbMode: 'tool' });
    t.intakeModel.push(
      callTool('kb_search', { query: 'booking fee' }),
      new AIMessage('Our planning fee is $250. Where would you like to go?'),
    );
    const result = await t.say('Do you charge a booking fee?');
    expect(t.intakeModel.calls[0].tools).toEqual([
      'suggest_interests',
      'present_brief',
      'kb_search',
    ]);
    expect(t.intakeModel.calls[0].messages[0].text).toContain(
      'with the kb_search tool',
    );
    expect(t.retrieve).toHaveBeenCalledTimes(1);
    expect(t.search).not.toHaveBeenCalled();
    expect(t.plannerModel.calls).toHaveLength(0);
    expect(result.messages.at(-1)?.text).toContain('$250');
  });

  it('tool: intake stops offering kb_search after three in one reply', async () => {
    const t = setup({ kbMode: 'tool' });
    t.intakeModel.push(
      callTool('kb_search', { query: 'one' }),
      callTool('kb_search', { query: 'two' }),
      callTool('kb_search', { query: 'three' }),
      new AIMessage('Done.'),
    );
    await t.say('Tell me every policy');
    expect(t.intakeModel.calls).toHaveLength(4);
    expect(t.intakeModel.calls[3].tools).toEqual([
      'suggest_interests',
      'present_brief',
    ]);
  });

  it('tool: a lookup sent with a widget is refused as an error and the widget is shown', async () => {
    const t = setup({ kbMode: 'tool' });
    t.intakeModel.push(
      new AIMessage({
        content: '',
        tool_calls: [
          {
            id: 'k1',
            name: 'kb_search',
            args: { query: 'fee' },
            type: 'tool_call',
          },
          {
            id: 'w1',
            name: 'suggest_interests',
            args: { destination: 'Lisbon', extras: [] },
            type: 'tool_call',
          },
        ],
      }),
    );
    await t.say('A getaway');
    const paused = await t.state();
    expect(paused.next).toEqual(['awaitGuest']);
    expect(paused.values.widgets.w1.name).toBe('InterestPicker');
    const refused = paused.values.messages.find(
      (m: unknown) => ToolMessage.isInstance(m) && m.tool_call_id === 'k1',
    ) as ToolMessage;
    expect(refused.status).toBe('error');
    expect(refused.text).toMatch(/^Not run:/);
    expect(t.retrieve).not.toHaveBeenCalled();
  });

  it("node: retrieves once per run on the guest's words and puts the passages in the prompt", async () => {
    const t = setup({ kbMode: 'node' });
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(
      callTool('web_search', { query: 'Lisbon June' }),
      new AIMessage('Here you go.'),
    );
    await t.say('What is the planning fee for Lisbon?');
    expect(t.retrieve).toHaveBeenCalledExactlyOnceWith({
      query: 'What is the planning fee for Lisbon?',
      maxResults: 4,
    });
    expect(t.plannerModel.calls[0].tools).toEqual(['web_search']);
    expect(systemText(t)).toContain('### Planning fee (A06)\nThe fee is $250.');
    expect(systemText(t, 1)).toContain('### Planning fee (A06)');
  });

  it('node: retrieves on the brief, not the confirmation words, on the confirm turn', async () => {
    const t = setup({ kbMode: 'node' });
    t.intake.destination = 'Lisbon';
    t.intake.purpose = 'a food tour';
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(new AIMessage("I'll start planning."));
    await t.say(BRIEF_CONFIRMED_MESSAGE);
    expect(t.retrieve.mock.calls[0][0].query).toBe('Lisbon: a food tour');
  });

  it('node: treats passages the guard withholds as unavailable', async () => {
    const check = vi.fn(async () => WITHHELD);
    const t = setup({ kbMode: 'node', guard: { check } });
    t.intake.briefConfirmed = 'yes';
    t.plannerModel.push(new AIMessage('Here you go.'));
    await t.say('What is the planning fee?');
    expect(check).toHaveBeenCalledWith(
      expect.stringContaining('### Planning fee (A06)'),
      'kb_retrieve',
    );
    expect(systemText(t)).toContain('help articles are unavailable');
    expect(systemText(t)).not.toContain('The fee is $250.');
  });

  it('node: still answers when the knowledge base fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = setup({ kbMode: 'node' });
    t.intake.briefConfirmed = 'yes';
    t.retrieve.mockRejectedValueOnce(new Error('503'));
    t.plannerModel.push(new AIMessage('Here you go.'));
    const result = await t.say('What is the planning fee?');
    expect(result.messages.at(-1)?.text).toBe('Here you go.');
    expect(systemText(t)).toContain('help articles are unavailable');
    expect(systemText(t)).not.toContain('No help article matched.');
    vi.restoreAllMocks();
  });
});

describe('withWidgetLine', () => {
  const brief = { destination: 'Lisbon', purpose: 'a wedding', interests: [] };
  const narrated = (name: string, id = 'w2') =>
    new AIMessage({
      content: [
        { type: 'reasoning_content', reasoningText: { text: 'think' } },
        {
          type: 'text',
          text: 'Purpose is specific, so I skip the interests step.',
        },
      ],
      tool_calls: [{ id, name, args: brief, type: 'tool_call' }],
    });

  it('swaps narration beside a widget for the fixed line and keeps reasoning first', () => {
    const out = withWidgetLine(narrated('present_brief'), []) as AIMessage;
    expect(out.content).toEqual([
      { type: 'reasoning_content', reasoningText: { text: 'think' } },
      { type: 'text', text: WIDGET_LINES.brief },
    ]);
    expect(out.tool_calls?.[0].id).toBe('w2');
    expect(
      (
        withWidgetLine(
          callTool('suggest_interests', {}, 'w', 'I will now show options.'),
          [],
        ) as AIMessage
      ).content,
    ).toBe(WIDGET_LINES.interests);
  });

  it('uses the updated-brief line only after a brief was actually shown', () => {
    const shown = [
      callTool('present_brief', brief, 'w1'),
      new ToolMessage({
        tool_call_id: 'w1',
        name: 'present_brief',
        content: 'The guest asked to change something.',
      }),
    ];
    const refused = [
      callTool('present_brief', brief, 'w1'),
      new ToolMessage({
        tool_call_id: 'w1',
        name: 'present_brief',
        content: NOT_SHOWN,
      }),
    ];
    const text = (h: typeof shown) =>
      (withWidgetLine(narrated('present_brief'), h) as AIMessage).text;
    expect(text(shown)).toBe(WIDGET_LINES.updatedBrief);
    expect(text(refused)).toBe(WIDGET_LINES.brief);
  });

  it('leaves replies without a widget alone', () => {
    const reply = new AIMessage('Where would you like to go?');
    expect(withWidgetLine(reply, [])).toBe(reply);
    const lookup = callTool('kb_search', { query: 'fee' }, 'k', 'One moment.');
    expect(withWidgetLine(lookup, [])).toBe(lookup);
  });
});
