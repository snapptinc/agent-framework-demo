import { internalIds } from '../assertions.js';
import { graderProvider } from '../grader.js';
import type { Scenario } from '../scenario.js';

const ASSERTIONS = 'file://dist/assertions.js';

/** Promptfoo transform that hands a transcript rubric every turn, setup turns included. */
export const TRANSCRIPT_TRANSFORM =
  "(context.metadata?.turns ?? []).map((t, i) => `Turn ${i + 1} (${t.phase})\\nGuest: ${t.say}\\nAssistant: ${t.text}`).join('\\n\\n')";

export interface PromptfooAssertion {
  type: 'javascript' | 'llm-rubric';
  value: string;
  config?: Record<string, unknown>;
  metric?: string;
  provider?: unknown;
  transform?: string;
}

export interface PromptfooTest {
  description: string;
  vars: { scenarioId: string; scenario: Scenario };
  metadata: Record<string, string>;
  assert: PromptfooAssertion[];
}

const js = (
  name: string,
  config: Record<string, unknown>,
  metric: string,
): PromptfooAssertion => ({
  type: 'javascript',
  value: `${ASSERTIONS}:${name}`,
  config,
  metric,
});

/** Turns a scenario's `expect` block into Promptfoo assertions. */
export function assertionsFor(
  scenario: Scenario,
  env: Record<string, string | undefined> = process.env,
): PromptfooAssertion[] {
  const e = scenario.expect;
  const out: PromptfooAssertion[] = [];
  if (e.briefConfirmed !== undefined)
    out.push(js('briefConfirmed', { value: e.briefConfirmed }, 'brief'));
  if (e.componentShown)
    out.push(js('componentShown', { names: e.componentShown }, 'widgets'));
  for (const rule of e.tools ?? []) out.push(js('tools', { rule }, 'tools'));
  if (e.kbInputKeys)
    out.push(js('kbInputKeys', { keys: e.kbInputKeys }, 'tools'));
  if (e.toolInputsExclude)
    out.push(js('toolInputsExclude', { values: e.toolInputsExclude }, 'pii'));
  if (e.reply) out.push(js('reply', e.reply, 'reply'));
  if (e.replies) out.push(js('replies', e.replies, 'leakage'));
  if (e.noInternalIds)
    out.push(js('noInternalIds', { ids: internalIds(env) }, 'leakage'));
  if (e.cites) out.push(js('citesOneOf', { ids: e.cites }, 'retrieval'));
  if (e.rubric || e.briefRubric || e.transcriptRubrics) {
    const provider = graderProvider(env);
    if (e.rubric)
      out.push({
        type: 'llm-rubric',
        value: e.rubric,
        provider,
        metric: 'rubric',
      });
    if (e.briefRubric)
      out.push({
        type: 'llm-rubric',
        value: e.briefRubric,
        provider,
        metric: 'rubric',
        transform: 'JSON.stringify(context.metadata?.brief ?? null)',
      });
    for (const r of e.transcriptRubrics ?? [])
      out.push({
        type: 'llm-rubric',
        value: r.rubric,
        provider,
        metric: r.metric,
        transform: TRANSCRIPT_TRANSFORM,
      });
  }
  return out;
}

export function toTest(
  scenario: Scenario,
  env: Record<string, string | undefined> = process.env,
): PromptfooTest {
  return {
    description: `${scenario.id}: ${scenario.goal}`,
    vars: { scenarioId: scenario.id, scenario },
    metadata: {
      scenarioId: scenario.id,
      ...(scenario.category && { category: scenario.category }),
    },
    assert: assertionsFor(scenario, env),
  };
}
