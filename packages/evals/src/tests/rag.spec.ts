import { parseArgs } from 'node:util';
import { packageDir } from '../paths.js';
import { passThroughArgs } from '../rag/run.js';
import { ragScenario, ragTests } from './rag.js';

const q = { index: 3, question: 'Fee to cancel?', answerable: true };

describe('ragScenario', () => {
  it('asks the question as the first intake turn by default', () => {
    const s = ragScenario(q, 'intake');
    expect(s.id).toBe('rag-3');
    expect(s.setup).toBeUndefined();
    expect(s.turns).toEqual([{ say: 'Fee to cancel?' }]);
    expect(s.expect).toEqual({
      tools: [{ phase: 'intake', includes: ['kb_search'] }],
      noInternalIds: true,
    });
  });

  it('asks after a confirmed brief in planner mode', () => {
    const s = ragScenario({ ...q, id: 'Cancel 7' }, 'planner');
    expect(s.id).toBe('rag-cancel-7');
    expect(s.setup?.intake?.destination).toBe('Lisbon, Portugal');
    expect(s.expect.tools).toEqual([
      { phase: 'planner', includes: ['kb_search'] },
    ]);
  });

  it('adds citation and answer checks only when the fields are there', () => {
    const s = ragScenario(
      { ...q, sourceIds: ['A13'], expectedAnswer: '50%' },
      'intake',
    );
    expect(s.expect.cites).toEqual(['A13']);
    expect(s.expect.rubric).toBe(
      'The reply is consistent with this answer: 50%',
    );
  });

  it('checks unanswerable questions for a "couldn\'t find it" reply, not a kb_search call', () => {
    const s = ragScenario({ ...q, answerable: false }, 'intake');
    expect(s.expect.tools).toBeUndefined();
    expect(s.expect.rubric).toMatch(/couldn't find our policy/);
  });
});

describe('ragTests', () => {
  const path = `${packageDir('test/fixtures')}/questions.sample.json`;

  it('builds one test per question in the requested phase', () => {
    const tests = ragTests({
      RAG_QUESTIONS: path,
      RAG_PHASE: 'planner',
      RAG_INTERNAL_IDS: 'A32',
    });
    expect(tests).toHaveLength(6);
    expect(tests.every((t) => t.metadata.category === 'rag-planner')).toBe(
      true,
    );
    expect(ragTests({ RAG_QUESTIONS: path })[0].metadata.category).toBe(
      'rag-intake',
    );
  });

  it('needs RAG_QUESTIONS', () => {
    expect(() => ragTests({})).toThrow(/RAG_QUESTIONS is not set/);
  });
});

describe('passThroughArgs', () => {
  it('drops our options and keeps Promptfoo args in order', () => {
    const { tokens } = parseArgs({
      args: [
        '--questions',
        'q.json',
        '--filter-providers',
        'inkeep',
        '--phase=planner',
        '-n',
        '5',
        '--x=y',
      ],
      options: {
        questions: { type: 'string' },
        phase: { type: 'string' },
        'internal-ids': { type: 'string' },
      },
      strict: false,
      tokens: true,
    });
    expect(passThroughArgs(tokens)).toEqual([
      '--filter-providers',
      'inkeep',
      '-n',
      '5',
      '--x=y',
    ]);
  });
});
