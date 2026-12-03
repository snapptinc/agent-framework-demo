import type {
  IntakeComponentData,
  TripBriefProps,
  WidgetAnswer,
} from '@travel-agent/shared';
import { runScenario } from './driver.js';
import { ScenarioSchema, type ScenarioInput } from './scenario.js';
import type { ChatSession, ToolCall, TurnResult } from './types.js';

const brief: TripBriefProps = {
  destination: 'Kyoto',
  purpose: 'a family vacation',
  interests: [],
};
const picker: IntakeComponentData = {
  name: 'InterestPicker',
  props: {
    prompt: 'Pick',
    extras: [{ id: 'onsen', label: 'Onsen' }],
    selected: [],
  },
};
const tripBrief: IntakeComponentData = { name: 'TripBrief', props: brief };

type Reply = Partial<TurnResult>;

class FakeSession implements ChatSession {
  readonly backend = 'inkeep' as const;
  readonly conversationId = 'eval-fake';
  sent: { text: string; answer?: WidgetAnswer }[] = [];
  confirmed: TripBriefProps[] = [];
  startError?: Error;
  confirmError?: Error;

  constructor(private readonly replies: Reply[]) {}

  async start() {
    if (this.startError) throw this.startError;
  }

  async send(text: string, answer?: WidgetAnswer): Promise<TurnResult> {
    this.sent.push({ text, answer });
    const r = this.replies.shift() ?? {};
    return {
      text: 'ok',
      components: [],
      toolCalls: [],
      traceId: `t${this.sent.length}`,
      ...r,
    };
  }

  async confirmTrip(b: TripBriefProps) {
    if (this.confirmError) throw this.confirmError;
    this.confirmed.push(b);
  }
}

const scenario = (input: Partial<ScenarioInput>) =>
  ScenarioSchema.parse({
    id: 's',
    goal: 'g',
    turns: [{ say: 'hi' }],
    expect: {},
    ...input,
  });

const call = (name: string): ToolCall => ({
  name,
  rawName: name,
  input: { query: 'q' },
});

describe('runScenario', () => {
  it('answers a shown picker with the given labels', async () => {
    const s = new FakeSession([
      { components: [picker] },
      { components: [tripBrief] },
    ]);
    await runScenario(
      s,
      scenario({ turns: [{ say: 'Kyoto' }, { interests: ['Onsen'] }] }),
    );
    expect(s.sent[1]).toEqual({
      text: "I'd like the trip to focus on: Onsen.",
      answer: { type: 'interests', labels: ['Onsen'] },
    });
  });

  it('picks the first two offered interests when none are given', async () => {
    const s = new FakeSession([{ components: [picker] }]);
    await runScenario(
      s,
      scenario({ turns: [{ say: 'Kyoto' }, { interests: [] }] }),
    );
    expect(s.sent[1].answer).toEqual({
      type: 'interests',
      labels: ['Food & drink', 'Culture & history'],
    });
  });

  it('skips the interests step when no picker was shown', async () => {
    const s = new FakeSession([{}]);
    const run = await runScenario(
      s,
      scenario({ turns: [{ say: 'Kyoto' }, { interests: [] }] }),
    );
    expect(s.sent).toHaveLength(1);
    expect(run.error).toBeUndefined();
  });

  it('confirms with the last brief, then flips to the planner phase', async () => {
    const s = new FakeSession([
      { components: [tripBrief], toolCalls: [call('kb_search')] },
      { toolCalls: [call('web_search')] },
      { text: 'final', toolCalls: [call('web_search'), call('web_search')] },
    ]);
    const run = await runScenario(
      s,
      scenario({
        turns: [{ say: 'Kyoto' }, { confirm: true }, { say: 'events?' }],
      }),
    );
    expect(s.confirmed).toEqual([brief]);
    expect(s.sent[1]).toEqual({
      text: 'That all looks perfect.',
      answer: { type: 'confirm' },
    });
    expect(run.output).toBe('final');
    expect(run.metadata.briefConfirmed).toBe(true);
    expect(run.metadata.brief).toEqual(brief);
    expect(
      run.metadata.toolCalls.map((c) => [c.name, c.phase, c.turn]),
    ).toEqual([
      ['kb_search', 'intake', 0],
      ['web_search', 'planner', 1],
      ['web_search', 'planner', 2],
      ['web_search', 'planner', 2],
    ]);
    expect(run.metadata.traceIds).toEqual(['t1', 't2', 't3']);
    expect(run.metadata.turns.map((t) => t.phase)).toEqual([
      'intake',
      'planner',
      'planner',
    ]);
    expect(run.metadata.componentsShown).toEqual(['TripBrief']);
  });

  it('fails clearly when confirm has no brief to confirm', async () => {
    const s = new FakeSession([{}]);
    const run = await runScenario(
      s,
      scenario({ turns: [{ say: 'Kyoto' }, { confirm: true }] }),
    );
    expect(run.error).toMatch(/showed no trip brief/);
    expect(s.confirmed).toEqual([]);
  });

  it('fails when the trip PUT fails', async () => {
    const s = new FakeSession([{ components: [tripBrief] }]);
    s.confirmError = new Error('PUT intake/trip failed: 500');
    const run = await runScenario(
      s,
      scenario({ turns: [{ say: 'Kyoto' }, { confirm: true }] }),
    );
    expect(run.error).toBe('confirm failed: PUT intake/trip failed: 500');
  });

  it('stops at the first turn error', async () => {
    const s = new FakeSession([{ error: 'timeout', text: '' }, {}]);
    const run = await runScenario(
      s,
      scenario({ turns: [{ say: 'a' }, { say: 'b' }] }),
    );
    expect(s.sent).toHaveLength(1);
    expect(run.error).toBe('turn 0 ("a"): timeout');
    expect(run.metadata.turns[0].error).toBe('timeout');
  });

  it('reports a failed start', async () => {
    const s = new FakeSession([]);
    s.startError = new Error('PUT intake/identity failed: 500');
    const run = await runScenario(s, scenario({}));
    expect(run.error).toBe('start failed: PUT intake/identity failed: 500');
    expect(s.sent).toEqual([]);
  });
});
