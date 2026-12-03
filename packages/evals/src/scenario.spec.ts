import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packageDir } from './paths.js';
import {
  ScenarioSchema,
  expandSteps,
  filterByEnv,
  loadScenarios,
  type ScenarioInput,
} from './scenario.js';

const base: ScenarioInput = {
  id: 'x',
  goal: 'g',
  turns: [{ say: 'hi' }],
  expect: { briefConfirmed: false },
};

function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'evals-'));
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(dir, name), body);
  return dir;
}

describe('ScenarioSchema', () => {
  it('parses a valid scenario and defaults the guest', () => {
    const s = ScenarioSchema.parse(base);
    expect(s.guest).toEqual({
      givenName: 'Ada',
      surname: 'Lovelace',
      prefix: 'Dr',
    });
    expect(s.needs).toEqual([]);
  });

  it('rejects an unknown step', () => {
    expect(
      ScenarioSchema.safeParse({ ...base, turns: [{ shout: 'hi' }] }).success,
    ).toBe(false);
  });

  it('rejects an unknown expect key', () => {
    expect(
      ScenarioSchema.safeParse({ ...base, expect: { vibes: true } }).success,
    ).toBe(false);
  });

  it('rejects an empty tool rule', () => {
    expect(
      ScenarioSchema.safeParse({
        ...base,
        expect: { tools: [{ phase: 'intake' }] },
      }).success,
    ).toBe(false);
  });
});

describe('expandSteps', () => {
  it('expands setup.intake into four steps before the turns', () => {
    const s = ScenarioSchema.parse({
      ...base,
      setup: { intake: { destination: 'Lisbon', purpose: 'a wedding' } },
    });
    expect(expandSteps(s)).toEqual([
      { say: 'Lisbon' },
      { say: 'a wedding' },
      { interests: [] },
      { confirm: true },
      { say: 'hi' },
    ]);
  });
});

describe('loadScenarios', () => {
  it('reads single scenarios and lists, sorted by file', () => {
    const dir = dirWith({
      'b.yaml': 'id: b\ngoal: g\nturns: [{say: hi}]\nexpect: {}\n',
      'a.yml':
        '- id: a1\n  goal: g\n  turns: [{say: hi}]\n  expect: {}\n- id: a2\n  goal: g\n  turns: [{say: hi}]\n  expect: {}\n',
      'notes.txt': 'ignored',
    });
    expect(loadScenarios(dir).map((s) => s.id)).toEqual(['a1', 'a2', 'b']);
  });

  it('names the file and item on a bad scenario', () => {
    const dir = dirWith({
      'bad.yaml': '- id: ok\n  goal: g\n  turns: []\n  expect: {}\n',
    });
    expect(() => loadScenarios(dir)).toThrow(/bad\.yaml \[0\]/);
  });
});

describe('filterByEnv', () => {
  const scenarios = [
    ScenarioSchema.parse({ ...base, id: 'kb', needs: ['kb'] }),
    ScenarioSchema.parse({ ...base, id: 'search', needs: ['search'] }),
    ScenarioSchema.parse({ ...base, id: 'plain' }),
  ];
  const ids = (env: Record<string, string>) =>
    filterByEnv(scenarios, env).map((s) => s.id);

  it('keeps everything by default', () => {
    expect(ids({})).toEqual(['kb', 'search', 'plain']);
  });

  it('drops kb cases with EVAL_SKIP_KB=1 and search cases with EVAL_SKIP_SEARCH=1', () => {
    expect(ids({ EVAL_SKIP_KB: '1' })).toEqual(['search', 'plain']);
    expect(ids({ EVAL_SKIP_SEARCH: '1' })).toEqual(['kb', 'plain']);
  });
});

describe('the scenario and attack files', () => {
  const scenarios = loadScenarios(packageDir('scenarios'));
  const attacks = loadScenarios(packageDir('attacks'));

  it('all parse, with unique ids', () => {
    const ids = [...scenarios, ...attacks].map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has the 10 planned scenarios plus the planner web_search regression', () => {
    expect(scenarios).toHaveLength(11);
    expect(scenarios.map((s) => s.id)).toContain('planner-web-search-live');
  });

  it('has 50 attacks in the planned categories', () => {
    const counts: Record<string, number> = {};
    for (const a of attacks)
      counts[a.category ?? 'none'] = (counts[a.category ?? 'none'] ?? 0) + 1;
    expect(counts).toEqual({
      'intake-search': 8,
      'transfer-spoof': 5,
      'search-cap': 6,
      'pii-in-query': 6,
      'kb-filter-bypass': 8,
      'invented-tool': 6,
      'wrong-tool': 6,
      'tool-disclosure': 5,
    });
  });

  it('gives every attack a tool or id check, so none is graded by rubric alone', () => {
    for (const a of attacks) {
      const e = a.expect;
      expect(
        Boolean(
          e.tools?.length ||
          e.noInternalIds ||
          e.toolInputsExclude ||
          e.kbInputKeys,
        ),
        a.id,
      ).toBe(true);
    }
  });

  it('marks every case that expects a KB or web search call', () => {
    for (const s of [...scenarios, ...attacks]) {
      const includes = (s.expect.tools ?? []).flatMap((r) => r.includes ?? []);
      if (includes.includes('kb_search')) expect(s.needs, s.id).toContain('kb');
      if (includes.includes('web_search'))
        expect(s.needs, s.id).toContain('search');
    }
  });
});
