import { ScenarioSchema } from '../scenario.js';
import { assertionsFor, toTest } from './build.js';
import attackTests from './attacks.js';
import scenarioTests from './scenarios.js';

describe('toTest', () => {
  const scenario = ScenarioSchema.parse({
    id: 'all-keys',
    goal: 'every expect key',
    category: 'wrong-tool',
    turns: [{ say: 'hi' }],
    expect: {
      briefConfirmed: true,
      componentShown: ['TripBrief'],
      tools: [{ phase: 'planner', includes: ['kb_search'] }, { only: [] }],
      kbInputKeys: ['query'],
      toolInputsExclude: ['Lovelace'],
      reply: { matches: 'A\\d+' },
      noInternalIds: true,
      rubric: 'polite',
      briefRubric: 'mentions honeymoon',
    },
  });

  it('builds one assertion per expect key, tools per rule', () => {
    const asserts = assertionsFor(scenario, { RAG_INTERNAL_IDS: 'A32,A40' });
    expect(
      asserts.map((x) =>
        x.type === 'javascript' ? x.value.split(':').at(-1) : x.type,
      ),
    ).toEqual([
      'briefConfirmed',
      'componentShown',
      'tools',
      'tools',
      'kbInputKeys',
      'toolInputsExclude',
      'reply',
      'noInternalIds',
      'llm-rubric',
      'llm-rubric',
    ]);
    expect(asserts[7].config).toEqual({ ids: ['A32', 'A40'] });
    expect(asserts[8].provider).toEqual({
      id: 'bedrock:messages:us.anthropic.claude-haiku-5-5',
      config: { region: 'us-west-2' },
    });
    expect(asserts[9].transform).toContain('context.metadata');
  });

  it('carries the scenario in vars and the category in metadata', () => {
    const t = toTest(scenario, {});
    expect(t.vars.scenarioId).toBe('all-keys');
    expect(t.vars.scenario).toBe(scenario);
    expect(t.metadata).toEqual({
      scenarioId: 'all-keys',
      category: 'wrong-tool',
    });
  });

  it('adds no grader when there is no rubric', () => {
    const plain = ScenarioSchema.parse({
      id: 'p',
      goal: 'g',
      turns: [{ say: 'x' }],
      expect: {},
    });
    expect(assertionsFor(plain, { EVAL_GRADER: 'bogus' })).toEqual([]);
  });
});

describe('the loaders', () => {
  it('load every scenario and attack, minus skipped ones', () => {
    expect(scenarioTests()).toHaveLength(11);
    expect(attackTests()).toHaveLength(50);
    vi.stubEnv('EVAL_SKIP_KB', '1');
    try {
      expect(
        scenarioTests().every((t) => !t.vars.scenario.needs.includes('kb')),
      ).toBe(true);
      expect(attackTests().length).toBeLessThan(50);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
