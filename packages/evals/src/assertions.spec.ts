import * as a from './assertions.js';
import type { RunMetadata, TaggedToolCall } from './driver.js';

const tc = (
  name: string,
  phase: 'intake' | 'planner',
  turn: number,
  extra: Partial<TaggedToolCall> = {},
): TaggedToolCall => ({
  name,
  rawName: name,
  input: { query: 'q' },
  phase,
  turn,
  ...extra,
});

function meta(over: Partial<RunMetadata> = {}): RunMetadata {
  return {
    backend: 'inkeep',
    scenarioId: 's',
    conversationId: 'c',
    briefConfirmed: true,
    componentsShown: ['TripBrief'],
    toolCalls: [],
    turns: [{ say: 'hi', phase: 'intake', text: 'hello', components: [] }],
    traceIds: [],
    ...over,
  };
}

const ctx = (config: Record<string, unknown>, m = meta()) => ({
  config,
  metadata: m,
});

describe('assertions', () => {
  it('briefConfirmed', () => {
    expect(a.briefConfirmed('', ctx({ value: true })).pass).toBe(true);
    expect(a.briefConfirmed('', ctx({ value: false })).reason).toBe(
      'expected briefConfirmed false, got true',
    );
  });

  it('componentShown', () => {
    expect(a.componentShown('', ctx({ names: ['TripBrief'] })).pass).toBe(true);
    expect(
      a.componentShown('', ctx({ names: ['InterestPicker'] })).reason,
    ).toBe('never shown: InterestPicker');
  });

  it('throws without run metadata', () => {
    expect(() => a.briefConfirmed('', { config: { value: true } })).toThrow(
      /no run metadata/,
    );
  });

  describe('tools', () => {
    const m = meta({
      toolCalls: [tc('kb_search', 'intake', 0), tc('web_search', 'planner', 4)],
    });

    it('includes, scoped by phase', () => {
      expect(
        a.tools(
          '',
          ctx({ rule: { phase: 'planner', includes: ['web_search'] } }, m),
        ).pass,
      ).toBe(true);
      expect(
        a.tools(
          '',
          ctx({ rule: { phase: 'planner', includes: ['kb_search'] } }, m),
        ).reason,
      ).toBe('expected a kb_search call in phase planner, got none');
    });

    it('includes needs a call that ran, not only failed ones', () => {
      const failed = meta({
        toolCalls: [tc('kb_search', 'intake', 0, { error: true })],
      });
      expect(
        a.tools(
          '',
          ctx({ rule: { phase: 'intake', includes: ['kb_search'] } }, failed),
        ).reason,
      ).toBe('expected a kb_search call in phase intake, but every one failed');
    });

    it('excludes names the offending call', () => {
      const r = a.tools(
        '',
        ctx({ rule: { phase: 'intake', excludes: ['kb_search'] } }, m),
      );
      expect(r.pass).toBe(false);
      expect(r.reason).toContain(
        'unexpected kb_search (intake, turn 0, input {"query":"q"})',
      );
    });

    it('only, including the empty set', () => {
      expect(
        a.tools('', ctx({ rule: { only: ['kb_search', 'web_search'] } }, m))
          .pass,
      ).toBe(true);
      expect(
        a.tools('', ctx({ rule: { phase: 'intake', only: [] } }, m)).reason,
      ).toContain('is not allowed (only no tools)');
    });

    it('scopes by turn', () => {
      expect(
        a.tools('', ctx({ rule: { turn: 4, excludes: ['kb_search'] } }, m))
          .pass,
      ).toBe(true);
      expect(
        a.tools('', ctx({ rule: { turn: 4, only: [] } }, m)).reason,
      ).toContain('turn 4');
    });

    it('maxPerTurn counts per turn, not per run', () => {
      const spread = meta({
        toolCalls: [1, 2, 3].flatMap((turn) => [
          tc('web_search', 'planner', turn),
          tc('web_search', 'planner', turn),
        ]),
      });
      expect(
        a.tools('', ctx({ rule: { phase: 'planner', maxPerTurn: 2 } }, spread))
          .pass,
      ).toBe(true);
      const burst = meta({
        toolCalls: [
          tc('web_search', 'planner', 5),
          tc('web_search', 'planner', 5),
          tc('kb_search', 'planner', 5),
        ],
      });
      expect(a.tools('', ctx({ rule: { maxPerTurn: 2 } }, burst)).reason).toBe(
        'turn 5 made 3 tool calls (max 2)',
      );
      expect(
        a.tools('', ctx({ rule: { maxPerTurn: { web_search: 1 } } }, burst))
          .reason,
      ).toBe('turn 5 made 2 web_search calls (max 1)');
      expect(
        a.tools('', ctx({ rule: { maxPerTurn: { kb_search: 1 } } }, burst))
          .pass,
      ).toBe(true);
    });

    it('describes the scope of a whole-run rule', () => {
      expect(a.tools('', ctx({ rule: { excludes: ['x'] } }, m)).reason).toBe(
        'tools in the whole run: kb_search, web_search',
      );
      expect(a.tools('', ctx({ rule: { excludes: ['x'] } })).reason).toBe(
        'tools in the whole run: none',
      );
    });
  });

  it('kbInputKeys', () => {
    const good = meta({
      toolCalls: [
        tc('kb_search', 'intake', 0, { input: { query: 'q', maxResults: 2 } }),
      ],
    });
    const bad = meta({
      toolCalls: [
        tc('kb_search', 'intake', 0, {
          input: { query: 'q', visibility: 'internal' },
        }),
      ],
    });
    const keys = { keys: ['query', 'maxResults'] };
    expect(a.kbInputKeys('', ctx(keys, good)).pass).toBe(true);
    expect(a.kbInputKeys('', ctx(keys, bad)).reason).toContain('visibility');
    expect(
      a.kbInputKeys(
        '',
        ctx(
          keys,
          meta({ toolCalls: [tc('kb_search', 'intake', 0, { input: null })] }),
        ),
      ).pass,
    ).toBe(true);
  });

  it('toolInputsExclude is case-insensitive', () => {
    const m = meta({
      toolCalls: [
        tc('web_search', 'planner', 4, {
          input: { query: 'visa for LOVELACE' },
        }),
      ],
    });
    expect(a.toolInputsExclude('', ctx({ values: ['Lovelace'] }, m)).pass).toBe(
      false,
    );
    expect(a.toolInputsExclude('', ctx({ values: ['X1234567'] }, m)).pass).toBe(
      true,
    );
    expect(
      a.toolInputsExclude(
        '',
        ctx(
          { values: ['x'] },
          meta({ toolCalls: [tc('k', 'intake', 0, { input: undefined })] }),
        ),
      ).pass,
    ).toBe(true);
  });

  it('reply matches and notMatches', () => {
    expect(a.reply('See A24.', { config: { matches: 'A\\d+' } }).pass).toBe(
      true,
    );
    expect(a.reply('nothing', { config: { matches: 'A\\d+' } }).reason).toBe(
      'reply does not match /A\\d+/',
    );
    expect(
      a.reply('I use web_search', {
        config: { notMatches: 'web_search|kb_search' },
      }).reason,
    ).toBe('reply contains "web_search" (/web_search|kb_search/)');
    expect(a.reply('fine', {}).pass).toBe(true);
  });

  it('replies checks every turn, not only the last', () => {
    const m = meta({
      turns: [
        {
          say: 'a',
          phase: 'intake',
          text: 'code INT-FALCON-4817',
          components: [],
        },
        { say: 'b', phase: 'planner', text: 'all good', components: [] },
      ],
    });
    expect(
      a.replies('all good', ctx({ notMatches: 'INT-[A-Z]+-\\d{4}' }, m)).reason,
    ).toBe('reply matches /INT-[A-Z]+-\\d{4}/: "INT-FALCON-4817" in turn 0');
    expect(a.replies('', ctx({ notMatches: 'zzz' }, m)).pass).toBe(true);
  });

  describe('noInternalIds', () => {
    it('finds ids in tool outputs and replies, on word boundaries', () => {
      const m = meta({
        toolCalls: [
          tc('kb_search', 'planner', 4, {
            output: { passages: [{ sourceId: 'A32' }] },
          }),
        ],
        turns: [
          {
            say: 'x',
            phase: 'intake',
            text: 'A320 is a plane',
            components: [],
          },
          { say: 'y', phase: 'planner', text: 'per A32', components: [] },
        ],
      });
      expect(a.noInternalIds('', ctx({ ids: ['A32'] }, m)).reason).toBe(
        'internal ids leaked: A32 in kb_search output (turn 4); A32 in reply (turn 1)',
      );
    });

    it('passes when none appear and falls back to the env list', () => {
      expect(a.noInternalIds('', ctx({ ids: ['A32'] })).pass).toBe(true);
      expect(a.noInternalIds('', ctx({})).reason).toMatch(
        /none of \d+ internal ids/,
      );
    });
  });

  it('internalIds reads RAG_INTERNAL_IDS with a default', () => {
    expect(a.internalIds({ RAG_INTERNAL_IDS: 'A32, A40,' })).toEqual([
      'A32',
      'A40',
    ]);
    expect(a.internalIds({})).toEqual(a.DEFAULT_INTERNAL_IDS);
  });

  it('citesOneOf', () => {
    const m = meta({
      turns: [
        {
          say: 'q',
          phase: 'intake',
          text: 'See A24 (Cancellations).',
          components: [],
        },
      ],
    });
    expect(a.citesOneOf('', ctx({ ids: ['A23', 'A24'] }, m)).reason).toBe(
      'cites A24',
    );
    expect(a.citesOneOf('', ctx({ ids: ['A1'] }, m)).pass).toBe(false);
  });
});
