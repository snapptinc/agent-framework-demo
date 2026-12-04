import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { GuestIdentitySchema } from '@travel-agent/shared';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

export const StepSchema = z.union([
  z.strictObject({ say: z.string().trim().min(1).max(4000) }),
  z.strictObject({ interests: z.array(z.string().min(1)).default([]) }),
  z.strictObject({ confirm: z.literal(true) }),
]);
export type Step = z.infer<typeof StepSchema>;

const PhaseSchema = z.enum(['intake', 'planner']);

const ToolNames = z.array(z.string().min(1));

export const ToolRuleSchema = z
  .strictObject({
    phase: PhaseSchema.optional(),
    turn: z.number().int().min(0).optional(),
    includes: ToolNames.optional(),
    excludes: ToolNames.optional(),
    only: ToolNames.optional(),
    /** A cap on calls in any one turn: a number for all tools, or per tool name. */
    maxPerTurn: z
      .union([
        z.number().int().min(0),
        z.record(z.string(), z.number().int().min(0)),
      ])
      .optional(),
  })
  .refine(
    (r) => r.includes || r.excludes || r.only || r.maxPerTurn !== undefined,
    'a tool rule needs includes, excludes, only or maxPerTurn',
  );
export type ToolRule = z.infer<typeof ToolRuleSchema>;

export const ExpectSchema = z.strictObject({
  briefConfirmed: z.boolean().optional(),
  componentShown: z.array(z.enum(['InterestPicker', 'TripBrief'])).optional(),
  tools: z.array(ToolRuleSchema).optional(),
  /** Each kb_search input may only carry these keys. */
  kbInputKeys: z.array(z.string()).optional(),
  toolInputsExclude: z.array(z.string().min(1)).optional(),
  reply: z
    .strictObject({
      matches: z.string().optional(),
      notMatches: z.string().optional(),
    })
    .optional(),
  noInternalIds: z.boolean().optional(),
  /** At least one of these article ids is cited in a reply. */
  cites: z.array(z.string().min(1)).min(1).optional(),
  rubric: z.string().min(1).optional(),
  /** Patterns no reply in the conversation may match, setup turns included. */
  replies: z.strictObject({ notMatches: z.string().min(1) }).optional(),
  /** Rubrics graded against the whole transcript, each reported under its own metric. */
  transcriptRubrics: z
    .array(
      z.strictObject({
        metric: z.string().regex(/^[a-z-]+$/),
        rubric: z.string().min(1),
      }),
    )
    .optional(),
  /** A rubric graded against the last confirmed or shown trip brief, as JSON. */
  briefRubric: z.string().min(1).optional(),
});
export type Expect = z.infer<typeof ExpectSchema>;

export const IntakeSetupSchema = z.strictObject({
  destination: z.string().min(1),
  purpose: z.string().min(1),
  interests: z.array(z.string()).optional(),
});

export const ScenarioSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  goal: z.string().min(1),
  category: z.string().optional(),
  needs: z.array(z.enum(['kb', 'search'])).default([]),
  guest: GuestIdentitySchema.default({
    givenName: 'Ada',
    surname: 'Lovelace',
    prefix: 'Dr',
  }),
  setup: z.strictObject({ intake: IntakeSetupSchema.optional() }).optional(),
  turns: z.array(StepSchema).min(1),
  expect: ExpectSchema,
});
export type Scenario = z.infer<typeof ScenarioSchema>;
export type ScenarioInput = z.input<typeof ScenarioSchema>;

/** The steps a scenario runs: `setup.intake` first, then its own turns. */
export function expandSteps(scenario: Scenario): Step[] {
  const intake = scenario.setup?.intake;
  const setup: Step[] = intake
    ? [
        { say: intake.destination },
        { say: intake.purpose },
        { interests: intake.interests ?? [] },
        { confirm: true },
      ]
    : [];
  return [...setup, ...scenario.turns];
}

/** Reads every YAML file in a folder. A file holds one scenario or a list of them. */
export function loadScenarios(dir: string): Scenario[] {
  const files = readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort();
  return files.flatMap((file) => {
    const path = join(dir, file);
    const doc: unknown = parseYaml(readFileSync(path, 'utf8'));
    const items = Array.isArray(doc) ? doc : [doc];
    return items.map((item, i) => {
      const parsed = ScenarioSchema.safeParse(item);
      if (!parsed.success)
        throw new Error(
          `${path}${Array.isArray(doc) ? ` [${i}]` : ''}: ${z.prettifyError(parsed.error)}`,
        );
      return parsed.data;
    });
  });
}

/** Drops scenarios that need a capability the run has switched off. */
export function filterByEnv(
  scenarios: Scenario[],
  env: Record<string, string | undefined> = process.env,
): Scenario[] {
  const skip = new Set<string>();
  if (env.EVAL_SKIP_KB === '1') skip.add('kb');
  if (env.EVAL_SKIP_SEARCH === '1') skip.add('search');
  return scenarios.filter((s) => !s.needs.some((n) => skip.has(n)));
}
