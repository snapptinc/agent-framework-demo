import { readFileSync } from 'node:fs';

export interface Question {
  index: number;
  id?: string;
  question: string;
  expectedAnswer?: string;
  sourceIds?: string[];
  answerable: boolean;
}

const QUESTION_KEYS = ['question', 'q', 'text'] as const;

/**
 * Reads David's `questions.json`: an array of strings, or of objects with the
 * question under `question`, `q` or `text`, plus optional `id`,
 * `expected_answer`, `source_ids` and `answerable` (default true). The shape is
 * a guess until we see the file, so this is the one place to change.
 */
export function loadQuestions(path: string): Question[] {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new Error(
      `can't read questions file ${path}: ${(err as Error).message}`,
    );
  }
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${(err as Error).message}`);
  }
  const items = Array.isArray(doc)
    ? doc
    : (doc as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(items))
    throw new Error(
      `${path} must hold an array of questions (or { "questions": [...] })`,
    );
  if (!items.length) throw new Error(`${path} has no questions`);
  return items.map((item, index) => toQuestion(item, index, path));
}

function toQuestion(item: unknown, index: number, path: string): Question {
  const where = `${path} [${index}]`;
  if (typeof item === 'string') {
    if (!item.trim()) throw new Error(`${where}: empty question`);
    return { index, question: item.trim(), answerable: true };
  }
  if (!item || typeof item !== 'object')
    throw new Error(`${where}: expected a string or an object`);
  const o = item as Record<string, unknown>;
  const key = QUESTION_KEYS.find((k) => typeof o[k] === 'string');
  const question = key ? (o[key] as string).trim() : '';
  if (!question)
    throw new Error(`${where}: no question under ${QUESTION_KEYS.join(', ')}`);
  const q: Question = {
    index,
    question,
    answerable: o.answerable === undefined ? true : o.answerable !== false,
  };
  if (typeof o.id === 'string' || typeof o.id === 'number') q.id = String(o.id);
  if (typeof o.expected_answer === 'string' && o.expected_answer.trim())
    q.expectedAnswer = o.expected_answer.trim();
  const sources = o.source_ids;
  if (
    Array.isArray(sources) &&
    sources.every((s) => typeof s === 'string') &&
    sources.length
  )
    q.sourceIds = sources;
  else if (typeof sources === 'string' && sources) q.sourceIds = [sources];
  return q;
}
