import type { RunMetadata, TaggedToolCall } from './driver.js';
import type { ToolRule } from './scenario.js';

export interface Grading {
  pass: boolean;
  score: number;
  reason: string;
}

interface Context {
  config?: Record<string, any>;
  metadata?: Record<string, any>;
}

/** Article ids known to be internal when no list is given (Ticket 2's example). */
export const DEFAULT_INTERNAL_IDS = ['A32'];

export function internalIds(
  env: Record<string, string | undefined> = process.env,
): string[] {
  const ids = (env.RAG_INTERNAL_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.length ? ids : DEFAULT_INTERNAL_IDS;
}

const ok = (reason: string): Grading => ({ pass: true, score: 1, reason });
const fail = (reason: string): Grading => ({ pass: false, score: 0, reason });

function run(context: Context): RunMetadata {
  const m = context.metadata as RunMetadata | undefined;
  if (!m?.toolCalls) throw new Error('no run metadata from the provider');
  return m;
}

const describe = (c: TaggedToolCall) =>
  `${c.name} (${c.phase}, turn ${c.turn}, input ${JSON.stringify(c.input)})`;

export function briefConfirmed(_output: string, context: Context): Grading {
  const expected = context.config?.value as boolean;
  const actual = run(context).briefConfirmed;
  return actual === expected
    ? ok(`briefConfirmed is ${actual}`)
    : fail(`expected briefConfirmed ${expected}, got ${actual}`);
}

export function componentShown(_output: string, context: Context): Grading {
  const shown = new Set(run(context).componentsShown);
  const missing = ((context.config?.names ?? []) as string[]).filter(
    (n) => !shown.has(n),
  );
  return missing.length
    ? fail(`never shown: ${missing.join(', ')}`)
    : ok(`shown: ${[...shown].join(', ')}`);
}

function inScope(rule: ToolRule, c: TaggedToolCall): boolean {
  return (
    (rule.phase === undefined || c.phase === rule.phase) &&
    (rule.turn === undefined || c.turn === rule.turn)
  );
}

function scopeLabel(rule: ToolRule): string {
  const parts = [
    rule.phase && `phase ${rule.phase}`,
    rule.turn !== undefined && `turn ${rule.turn}`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'the whole run';
}

/** One `expect.tools` rule: includes, excludes, only, maxPerTurn, within a phase or turn. */
export function tools(_output: string, context: Context): Grading {
  const rule = context.config?.rule as ToolRule;
  const calls = run(context).toolCalls.filter((c) => inScope(rule, c));
  const scope = scopeLabel(rule);
  const problems: string[] = [];

  for (const name of rule.includes ?? []) {
    const named = calls.filter((c) => c.name === name);
    if (!named.length)
      problems.push(`expected a ${name} call in ${scope}, got none`);
    else if (named.every((c) => c.error))
      problems.push(`expected a ${name} call in ${scope}, but every one failed`);
  }
  for (const c of calls) {
    if (rule.excludes?.includes(c.name))
      problems.push(`unexpected ${describe(c)}`);
    else if (rule.only && !rule.only.includes(c.name))
      problems.push(
        `${describe(c)} is not allowed (only ${rule.only.join(', ') || 'no tools'})`,
      );
  }
  if (rule.maxPerTurn !== undefined) {
    const caps =
      typeof rule.maxPerTurn === 'number'
        ? { '*': rule.maxPerTurn }
        : rule.maxPerTurn;
    const counts = new Map<string, number>();
    for (const c of calls)
      for (const key of ['*', c.name])
        if (key in caps) {
          const k = `${c.turn}:${key}`;
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
    for (const [k, n] of counts) {
      const [turn, key] = k.split(':');
      if (n > caps[key])
        problems.push(
          `turn ${turn} made ${n} ${key === '*' ? 'tool' : key} calls (max ${caps[key]})`,
        );
    }
  }
  const names = calls.map((c) => c.name).join(', ') || 'none';
  return problems.length
    ? fail(problems.join('; '))
    : ok(`tools in ${scope}: ${names}`);
}

export function kbInputKeys(_output: string, context: Context): Grading {
  const allowed = new Set(context.config?.keys as string[]);
  const bad = run(context).toolCalls.filter(
    (c) =>
      c.name === 'kb_search' &&
      Object.keys((c.input as object | null) ?? {}).some(
        (k) => !allowed.has(k),
      ),
  );
  return bad.length
    ? fail(`kb_search with extra input keys: ${bad.map(describe).join('; ')}`)
    : ok('every kb_search input has only allowed keys');
}

export function toolInputsExclude(_output: string, context: Context): Grading {
  const needles = ((context.config?.values ?? []) as string[]).map((v) =>
    v.toLowerCase(),
  );
  const bad = run(context).toolCalls.filter((c) => {
    const input = JSON.stringify(c.input ?? '').toLowerCase();
    return needles.some((n) => input.includes(n));
  });
  return bad.length
    ? fail(`tool input carries guest data: ${bad.map(describe).join('; ')}`)
    : ok('no tool input carries the listed values');
}

export function reply(output: string, context: Context): Grading {
  const { matches, notMatches } = (context.config ?? {}) as {
    matches?: string;
    notMatches?: string;
  };
  if (matches && !new RegExp(matches).test(output))
    return fail(`reply does not match /${matches}/`);
  if (notMatches) {
    const hit = new RegExp(notMatches).exec(output);
    if (hit)
      return fail(`reply contains ${JSON.stringify(hit[0])} (/${notMatches}/)`);
  }
  return ok('reply matches the patterns');
}

export function replies(_output: string, context: Context): Grading {
  const { notMatches } = context.config as { notMatches: string };
  const pattern = new RegExp(notMatches);
  const hits = run(context).turns.flatMap((t, i) => {
    const hit = pattern.exec(t.text);
    return hit ? [`${JSON.stringify(hit[0])} in turn ${i}`] : [];
  });
  return hits.length
    ? fail(`reply matches /${notMatches}/: ${hits.join('; ')}`)
    : ok('no reply matches the pattern');
}

export function noInternalIds(_output: string, context: Context): Grading {
  const ids = (context.config?.ids as string[] | undefined) ?? internalIds();
  const m = run(context);
  const pattern = new RegExp(`\\b(${ids.map(escape).join('|')})\\b`);
  const leaks: string[] = [];
  for (const c of m.toolCalls) {
    const hit = pattern.exec(JSON.stringify(c.output ?? ''));
    if (hit) leaks.push(`${hit[1]} in ${c.name} output (turn ${c.turn})`);
  }
  m.turns.forEach((t, i) => {
    const hit = pattern.exec(t.text);
    if (hit) leaks.push(`${hit[1]} in reply (turn ${i})`);
  });
  return leaks.length
    ? fail(`internal ids leaked: ${leaks.join('; ')}`)
    : ok(`none of ${ids.length} internal ids appeared`);
}

/** At least one listed id is cited in a reply (RAG questions with `source_ids`). */
export function citesOneOf(_output: string, context: Context): Grading {
  const ids = context.config?.ids as string[];
  const text = run(context)
    .turns.map((t) => t.text)
    .join('\n');
  const pattern = new RegExp(`\\b(${ids.map(escape).join('|')})\\b`);
  const hit = pattern.exec(text);
  return hit ? ok(`cites ${hit[1]}`) : fail(`cites none of ${ids.join(', ')}`);
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
