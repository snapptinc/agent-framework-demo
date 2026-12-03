import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadQuestions } from './questions.js';

function file(body: string): string {
  const path = join(
    mkdtempSync(join(tmpdir(), 'questions-')),
    'questions.json',
  );
  writeFileSync(path, body);
  return path;
}

describe('loadQuestions', () => {
  it('reads plain strings', () => {
    expect(loadQuestions(file('["  Do you charge a fee? "]'))).toEqual([
      { index: 0, question: 'Do you charge a fee?', answerable: true },
    ]);
  });

  it('reads objects under question, q or text, or a { questions } wrapper', () => {
    const qs = loadQuestions(
      file(
        JSON.stringify({
          questions: [{ question: 'a?' }, { q: 'b?' }, { text: 'c?' }],
        }),
      ),
    );
    expect(qs.map((q) => q.question)).toEqual(['a?', 'b?', 'c?']);
  });

  it('keeps the optional fields', () => {
    const [q] = loadQuestions(
      file(
        JSON.stringify([
          {
            id: 7,
            question: 'x?',
            expected_answer: ' 50% ',
            source_ids: ['A13'],
            answerable: false,
          },
        ]),
      ),
    );
    expect(q).toEqual({
      index: 0,
      id: '7',
      question: 'x?',
      expectedAnswer: '50%',
      sourceIds: ['A13'],
      answerable: false,
    });
    expect(
      loadQuestions(file('[{"q":"y?","source_ids":"A1"}]'))[0].sourceIds,
    ).toEqual(['A1']);
  });

  it('gives clear errors', () => {
    expect(() => loadQuestions('/nope/questions.json')).toThrow(
      /can't read questions file/,
    );
    expect(() => loadQuestions(file('{oops'))).toThrow(/is not valid JSON/);
    expect(() => loadQuestions(file('{"a":1}'))).toThrow(/must hold an array/);
    expect(() => loadQuestions(file('[]'))).toThrow(/has no questions/);
    expect(() => loadQuestions(file('["  "]'))).toThrow(
      /\[0\]: empty question/,
    );
    expect(() => loadQuestions(file('[{"question":""}]'))).toThrow(
      /\[0\]: no question/,
    );
    expect(() => loadQuestions(file('[3]'))).toThrow(
      /\[0\]: expected a string or an object/,
    );
  });
});
