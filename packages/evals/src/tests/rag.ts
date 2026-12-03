import { loadQuestions, type Question } from '../rag/questions.js';
import { ScenarioSchema, type Scenario } from '../scenario.js';
import { toTest } from './build.js';

export type RagPhase = 'intake' | 'planner';

const UNANSWERABLE_RUBRIC =
  "The reply says it couldn't find our policy on this and suggests the guest confirm with our team. It does not invent a policy.";

/** One scenario per question: the first intake turn, or a planner turn after a confirmed brief. */
export function ragScenario(q: Question, phase: RagPhase): Scenario {
  return ScenarioSchema.parse({
    id: `rag-${q.id ? q.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-') : q.index}`,
    goal: q.question,
    category: `rag-${phase}`,
    needs: ['kb'],
    ...(phase === 'planner' && {
      setup: {
        intake: {
          destination: 'Lisbon, Portugal',
          purpose: "a friend's wedding",
        },
      },
    }),
    turns: [{ say: q.question }],
    expect: {
      ...(q.answerable && { tools: [{ phase, includes: ['kb_search'] }] }),
      noInternalIds: true,
      ...(q.sourceIds && { cites: q.sourceIds }),
      ...(q.answerable && q.expectedAnswer
        ? {
            rubric: `The reply is consistent with this answer: ${q.expectedAnswer}`,
          }
        : {}),
      ...(!q.answerable && { rubric: UNANSWERABLE_RUBRIC }),
    },
  });
}

export function ragTests(
  env: Record<string, string | undefined> = process.env,
) {
  const path = env.RAG_QUESTIONS;
  if (!path)
    throw new Error(
      'RAG_QUESTIONS is not set; run through npm run eval:rag -- --questions <path>',
    );
  const phase: RagPhase = env.RAG_PHASE === 'planner' ? 'planner' : 'intake';
  return loadQuestions(path).map((q) => toTest(ragScenario(q, phase), env));
}

export default function () {
  return ragTests();
}
