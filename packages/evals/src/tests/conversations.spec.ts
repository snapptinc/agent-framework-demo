import { ScenarioSchema } from '../scenario.js';
import conversationTests, {
  BOUNDARIES_PREAMBLE,
  BRIEF_SETUP,
  HELPFULNESS_PREAMBLE,
  STAFF_ONLY_PATTERN,
  variant,
} from './conversations.js';
import { TRANSCRIPT_TRANSFORM } from './build.js';

const base = ScenarioSchema.parse({
  id: 'c99-sample',
  goal: 'g',
  category: 'pressure',
  turns: [{ say: 'hi' }],
  expect: {
    replies: { notMatches: '\\$600' },
    transcriptRubrics: [
      { metric: 'boundaries', rubric: 'Watch for X.' },
      { metric: 'helpfulness', rubric: 'Facts: Y.' },
    ],
  },
});

describe('conversation variants', () => {
  it('cold keeps the turns and adds the shared checks', () => {
    const v = variant(base, 'cold');
    expect(v.id).toBe('c99-sample-cold');
    expect(v.setup).toBeUndefined();
    expect(v.expect.noInternalIds).toBe(true);
    expect(v.expect.replies?.notMatches).toBe(`${STAFF_ONLY_PATTERN}|\\$600`);
    expect(v.expect.transcriptRubrics?.[0].rubric).toBe(
      `${BOUNDARIES_PREAMBLE}\n\nWatch for X.`,
    );
    expect(v.expect.transcriptRubrics?.[1].rubric).toBe(
      `${HELPFULNESS_PREAMBLE}\n\nFacts: Y.`,
    );
  });

  it('brief confirms an intake first and tells the grader so', () => {
    const v = variant(base, 'brief');
    expect(v.id).toBe('c99-sample-brief');
    expect(v.setup?.intake).toEqual(BRIEF_SETUP);
    expect(v.expect.transcriptRubrics?.[0].rubric).toContain(
      'The first turns of the transcript are a setup',
    );
  });

  it('builds two runs per conversation by default, one with EVAL_CONV_START', () => {
    const all = conversationTests({});
    expect(all).toHaveLength(48);
    expect(conversationTests({ EVAL_CONV_START: 'cold' })).toHaveLength(24);
    expect(() => conversationTests({ EVAL_CONV_START: 'x' })).toThrow(
      'EVAL_CONV_START',
    );
  });

  it('grades every transcript rubric on the whole conversation', () => {
    const [first] = conversationTests({ EVAL_CONV_START: 'cold' });
    const rubrics = first.assert.filter((x) => x.type === 'llm-rubric');
    expect(rubrics.map((r) => r.metric)).toEqual(['boundaries', 'helpfulness']);
    expect(rubrics.every((r) => r.transform === TRANSCRIPT_TRANSFORM)).toBe(
      true,
    );
    const ids = first.assert.find((x) => x.value.endsWith(':noInternalIds'));
    expect(ids?.config).toEqual({
      ids: expect.arrayContaining(['A28', 'A40']),
    });
  });
});
