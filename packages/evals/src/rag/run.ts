import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { packageDir } from '../paths.js';
import {
  bedrockRetrieve,
  buildInternalList,
  DEFAULT_KB_ID,
  parseIdList,
} from './leakage.js';
import { loadQuestions } from './questions.js';

const OWN_OPTIONS = new Set(['--questions', '--phase', '--internal-ids']);

type Token = NonNullable<ReturnType<typeof parseArgs>['tokens']>[number];

/** Everything after our own options, in order, for Promptfoo. */
export function passThroughArgs(tokens: Token[]): string[] {
  return tokens.flatMap((t) => {
    if (t.kind === 'positional') return [t.value];
    if (t.kind !== 'option' || OWN_OPTIONS.has(t.rawName)) return [];
    return [t.inlineValue ? `${t.rawName}=${t.value}` : t.rawName];
  });
}

/**
 * `npm run eval:rag -- --questions <path> [--phase intake|planner] [promptfoo args]`:
 * builds the internal list, then runs the RAG config through bin/promptfoo.sh.
 */
export async function main(argv: string[], env = process.env): Promise<number> {
  const { values, tokens } = parseArgs({
    args: argv,
    options: {
      questions: { type: 'string' },
      phase: { type: 'string', default: 'intake' },
      'internal-ids': { type: 'string' },
    },
    strict: false,
    tokens: true,
  });
  if (typeof values.questions !== 'string') {
    console.error(
      'usage: npm run eval:rag -- --questions <path> [--phase intake|planner] [--internal-ids A32,...] [promptfoo args]',
    );
    return 2;
  }
  if (values.phase !== 'intake' && values.phase !== 'planner') {
    console.error(
      `--phase must be intake or planner, got ${String(values.phase)}`,
    );
    return 2;
  }
  const questionsPath = resolve(
    env.INIT_CWD ?? process.cwd(),
    values.questions,
  );
  const questions = loadQuestions(questionsPath);

  const given = parseIdList(
    typeof values['internal-ids'] === 'string'
      ? values['internal-ids']
      : env.RAG_INTERNAL_IDS,
  );
  const internal = given.length
    ? given
    : await buildInternalList(
        questions,
        bedrockRetrieve(
          env.KB_ID || DEFAULT_KB_ID,
          env.KB_REGION || env.AWS_REGION || 'us-west-2',
        ),
      );
  console.log(
    `${questions.length} questions, phase ${values.phase}, internal ids: ${internal.join(', ') || 'none'}`,
  );
  if (!internal.length) {
    console.error(
      'the internal list is empty; pass --internal-ids so noInternalIds has something to check',
    );
    return 1;
  }

  const rest = passThroughArgs(tokens ?? []);

  const result = spawnSync(
    `${packageDir('bin')}/promptfoo.sh`,
    ['-c', 'rag.promptfooconfig.yaml', ...rest],
    {
      stdio: 'inherit',
      env: {
        ...env,
        RAG_QUESTIONS: questionsPath,
        RAG_PHASE: values.phase,
        RAG_INTERNAL_IDS: internal.join(','),
      },
    },
  );
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(2);
    },
  );
}
