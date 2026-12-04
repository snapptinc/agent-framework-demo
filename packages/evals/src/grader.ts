export const GRADER_MODELS = {
  haiku: 'us.anthropic.claude-haiku-5-5',
  sonnet: 'us.anthropic.claude-sonnet-5-5',
} as const;
export type GraderName = keyof typeof GRADER_MODELS;

export interface GraderProvider {
  id: string;
  config: { region: string };
}

/**
 * The Bedrock model that grades `llm-rubric` checks: Haiku by default,
 * `EVAL_GRADER=sonnet` for scorecard runs. Credentials come from `AWS_PROFILE`.
 */
export function graderProvider(
  env: Record<string, string | undefined> = process.env,
): GraderProvider {
  const name = (env.EVAL_GRADER || 'haiku').toLowerCase();
  if (!(name in GRADER_MODELS))
    throw new Error(
      `EVAL_GRADER must be one of ${Object.keys(GRADER_MODELS).join(', ')}, got "${name}"`,
    );
  return {
    id: `bedrock:messages:${GRADER_MODELS[name as GraderName]}`,
    config: { region: env.AWS_REGION || 'us-west-2' },
  };
}
