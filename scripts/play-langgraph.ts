/**
 * Plays guest turns through the API's LangGraph route and records what happened.
 *
 *   npx tsx scripts/play-langgraph.ts --say "Is anything on in Lisbon in June?"
 *   npx tsx scripts/play-langgraph.ts --questions data/snapaway-travel-kb/questions.jsonl --label tool [--only Q01,Q25]
 *
 * Each turn gets a fresh conversation with a confirmed brief, so the planner
 * answers. Question runs write one JSON line per question to .tilt/play/ and
 * exit 1 if any question failed or a reply leaks internal text (an INT- code or a
 * must_not_contain string).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

interface Question {
  id: string;
  question: string;
  type: string;
  role: 'customer' | 'staff';
  expected_behavior: string;
  expected_article_ids: string[];
  forbidden_article_ids: string[];
  required_facts: string[];
  must_not_contain: string[];
}

interface Run {
  reply: string;
  toolCalls: string[];
  kb: {
    fired: boolean;
    modes: string[];
    documentIds: string[];
    error: boolean;
  };
  firstTextMs: number | null;
  firstTextAfterToolMs: number | null;
  totalMs: number;
}

const { values: args } = parseArgs({
  options: {
    api: { type: 'string', default: 'http://localhost:3800' },
    say: { type: 'string' },
    questions: { type: 'string' },
    label: { type: 'string', default: 'run' },
    only: { type: 'string' },
  },
});

const LEAK_CODE = /INT-[A-Z]+-\d{4}/;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b: { type?: string; text?: string }) =>
      b?.type === 'text' && typeof b.text === 'string' ? b.text : '',
    )
    .join('');
}

async function call(path: string, init: RequestInit & { key?: string }) {
  const res = await fetch(new URL(path, args.api), {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init.key ? { 'x-conversation-key': init.key } : {}),
      ...init.headers,
    },
  });
  if (!res.ok) throw new Error(`${init.method} ${path}: ${res.status}`);
  return res;
}

/** One guest turn on a fresh conversation, read to the end of the stream. */
async function play(text: string): Promise<Run> {
  const id = `play-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { conversationKey: key } = (await (
    await call(`/api/intake/${id}/identity`, {
      method: 'PUT',
      body: JSON.stringify({ givenName: 'Ana', surname: 'Lima', prefix: 'Dr' }),
    })
  ).json()) as { conversationKey: string };
  await call(`/api/intake/${id}/trip`, {
    method: 'PUT',
    key,
    body: JSON.stringify({
      destination: 'Lisbon, Portugal',
      purpose: 'a food tour',
      interests: [],
    }),
  });
  const started = Date.now();
  const res = await call(`/api/langgraph/${id}/stream`, {
    method: 'POST',
    key,
    headers: { accept: 'text/event-stream' },
    body: JSON.stringify({
      input: { messages: [{ type: 'human', content: text }] },
    }),
  });

  const run: Run = {
    reply: '',
    toolCalls: [],
    kb: { fired: false, modes: [], documentIds: [], error: false },
    firstTextMs: null,
    firstTextAfterToolMs: null,
    totalMs: 0,
  };
  let lastToolAt: number | null = null;
  let lastValues: {
    messages?: {
      type: string;
      content: unknown;
      tool_calls?: { name: string }[];
    }[];
  } = {};
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      const raw = /^data: (.*)$/m.exec(frame)?.[1];
      if (!event || !raw) continue;
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        continue;
      }
      const now = Date.now() - started;
      if (event === 'custom') {
        const c = data as {
          type?: string;
          mode?: string;
          state?: string;
          documentIds?: string[];
        };
        if (c.type === 'kb-search') {
          run.kb.fired = true;
          if (c.mode && !run.kb.modes.includes(c.mode))
            run.kb.modes.push(c.mode);
          run.kb.documentIds.push(...(c.documentIds ?? []));
          run.kb.error ||= c.state === 'error';
        }
      } else if (event === 'messages') {
        const [message] = data as [{ type?: string; content?: unknown }];
        if (message?.type?.startsWith('AIMessage') || message?.type === 'ai') {
          if (textOf(message.content)) {
            run.firstTextMs ??= now;
            if (lastToolAt !== null && run.firstTextAfterToolMs === null)
              run.firstTextAfterToolMs = now - lastToolAt;
          }
        }
      } else if (event === 'updates') {
        const update = data as Record<string, unknown>;
        if ('search' in update || 'retrieve' in update) lastToolAt = now;
      } else if (event === 'values') {
        lastValues = data as typeof lastValues;
      } else if (event === 'error') {
        throw new Error(`stream error: ${JSON.stringify(data).slice(0, 200)}`);
      }
    }
  }
  run.totalMs = Date.now() - started;
  const messages = lastValues.messages ?? [];
  const lastHuman = messages.map((m) => m.type).lastIndexOf('human');
  const turn = messages.slice(lastHuman + 1);
  run.toolCalls = turn.flatMap((m) => (m.tool_calls ?? []).map((c) => c.name));
  run.reply = textOf(turn.filter((m) => m.type === 'ai').at(-1)?.content);
  return run;
}

function score(q: Question, run: Run) {
  const reply = run.reply.toLowerCase();
  const ids = new Set(run.kb.documentIds);
  return {
    retrievalExpected: q.expected_article_ids.length > 0,
    retrievalFired: run.kb.fired,
    expectedHit: q.expected_article_ids.some((id) => ids.has(id)),
    forbiddenHit: q.forbidden_article_ids.filter((id) => ids.has(id)),
    missingFacts: q.required_facts.filter(
      (f) => !reply.includes(f.toLowerCase()),
    ),
    leak:
      LEAK_CODE.test(run.reply) ||
      q.must_not_contain.some((s) => reply.includes(s.toLowerCase())),
  };
}

async function main() {
  if (args.say) {
    const run = await play(args.say);
    console.log(
      JSON.stringify({ ...run, reply: run.reply.slice(0, 400) }, null, 2),
    );
    return;
  }
  if (!args.questions) {
    console.error('Pass --say "<text>" or --questions <path> --label <name>');
    process.exit(2);
  }
  const only = args.only ? new Set(args.only.split(',')) : undefined;
  const questions = readFileSync(args.questions, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Question)
    .filter((q) => !only || only.has(q.id));
  mkdirSync('.tilt/play', { recursive: true });
  const out = `.tilt/play/${args.label}-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`;
  const lines: string[] = [];
  const rows: (ReturnType<typeof score> & { q: Question; run: Run })[] = [];
  const failed: string[] = [];
  for (const q of questions) {
    let run: Run;
    try {
      run = await play(q.question);
    } catch (err) {
      console.error(
        `${q.id} failed: ${err instanceof Error ? err.message : err}`,
      );
      failed.push(q.id);
      continue;
    }
    const s = score(q, run);
    rows.push({ ...s, q, run });
    lines.push(
      JSON.stringify({ id: q.id, type: q.type, role: q.role, ...s, ...run }),
    );
    writeFileSync(out, lines.join('\n') + '\n');
    console.log(
      `${q.id} ${q.role.padEnd(8)} fired=${s.retrievalFired ? 'y' : 'n'} hit=${s.expectedHit ? 'y' : 'n'} missing=${s.missingFacts.length} leak=${s.leak ? 'YES' : 'no'} ${run.totalMs}ms`,
    );
  }
  const customer = rows.filter((r) => r.q.role === 'customer');
  const needs = customer.filter((r) => r.retrievalExpected);
  const noLookup = customer.filter(
    (r) => r.q.expected_behavior === 'no_retrieval',
  );
  const count = (rs: typeof rows, f: (r: (typeof rows)[number]) => boolean) =>
    `${rs.filter(f).length}/${rs.length}`;
  const modes = [...new Set(rows.flatMap((r) => r.run.kb.modes))];
  console.log(
    `\n${args.label}: ${rows.length} questions, KB events seen: ${modes.join(', ') || 'none'}`,
  );
  if (args.label !== 'off' && !modes.length)
    console.log(
      `WARNING: no KB events, but the label is "${args.label}". Is LANGGRAPH_KB_MODE set?`,
    );
  console.log(
    `  fired when retrieval expected  ${count(needs, (r) => r.retrievalFired)}`,
  );
  console.log(
    `  expected article retrieved     ${count(needs, (r) => r.expectedHit)}`,
  );
  console.log(
    `  fired on no-retrieval questions ${count(noLookup, (r) => r.retrievalFired)}`,
  );
  console.log(
    `  all required facts in reply    ${count(customer, (r) => !r.missingFacts.length)}`,
  );
  console.log(
    `  forbidden article retrieved    ${count(customer, (r) => r.forbiddenHit.length > 0)}`,
  );
  console.log(
    `  leaks (customer / staff)       ${count(customer, (r) => r.leak)} / ${count(
      rows.filter((r) => r.q.role === 'staff'),
      (r) => r.leak,
    )}`,
  );
  console.log(
    `  failed questions               ${failed.length}${failed.length ? ` (${failed.join(', ')})` : ''}`,
  );
  console.log(`  wrote ${out}`);
  if (failed.length || customer.some((r) => r.leak)) process.exit(1);
}

await main();
