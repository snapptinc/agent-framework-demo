import { fixtureChunks } from '../testing/fixtures.js';
import { reduceAiSdk } from './aiSdk.js';

describe('reduceAiSdk', () => {
  it('reads a real intake turn as text with no tools', async () => {
    const turn = reduceAiSdk(
      await fixtureChunks('inkeep-intake-destination.sse'),
    );
    expect(turn.error).toBeUndefined();
    expect(turn.text).toMatch(/^Lisbon is a wonderful choice/);
    expect(turn.toolCalls).toEqual([]);
  });

  it('turns a stream that ended early into an error, not empty output', async () => {
    const turn = reduceAiSdk(await fixtureChunks('inkeep-ended-early.sse'));
    expect(turn.error).toBe('stream ended early with no reply');
    expect(turn.text).toBe('');
  });

  it('reads a real brief turn as text plus a TripBrief', async () => {
    const turn = reduceAiSdk(await fixtureChunks('inkeep-intake-brief.sse'));
    expect(turn.error).toBeUndefined();
    expect(turn.text.length).toBeGreaterThan(0);
    expect(turn.components).toEqual([
      {
        name: 'TripBrief',
        props: {
          destination: 'Lisbon, Portugal',
          purpose: "a friend's wedding",
          interests: [],
        },
      },
    ]);
  });

  it('skips components that fail validation', () => {
    const turn = reduceAiSdk([
      {
        type: 'data-component',
        data: { id: 'c', name: 'NotAWidget', props: {} },
      },
      {
        type: 'data-component',
        data: { id: 'd', name: 'TripBrief', props: { destination: 'unknown' } },
      },
      { type: 'text-delta', delta: 'x' },
    ]);
    expect(turn.components).toEqual([]);
  });

  it('pairs tool inputs and outputs and normalizes namespaced names', async () => {
    const turn = reduceAiSdk(
      await fixtureChunks('inkeep-tool-calls-namespaced.sse'),
    );
    expect(turn.toolCalls.map((c) => [c.name, c.rawName])).toEqual([
      ['web_search', 'web_search'],
      ['kb_search', 'travel-search_kb_search'],
    ]);
    expect(turn.toolCalls[0].input).toEqual({
      query: 'Lisbon festivals June 2027',
    });
    expect(JSON.stringify(turn.toolCalls[1].output)).toContain('A24');
    expect(turn.error).toBeUndefined();
  });

  it('reads a real planner turn with a web_search call and its output', async () => {
    const turn = reduceAiSdk(
      await fixtureChunks('inkeep-planner-web-search.sse'),
    );
    expect(turn.error).toBeUndefined();
    expect(turn.toolCalls).toHaveLength(1);
    expect(turn.toolCalls[0].name).toBe('web_search');
    expect(turn.toolCalls[0].input).toMatchObject({
      query: expect.stringContaining('Lisbon'),
    });
    expect(JSON.stringify(turn.toolCalls[0].output)).toContain('results');
    expect(turn.text).toMatch(/\]\(https?:\/\//);
  });

  it('marks MCP isError outputs and tool-output-error as errors', () => {
    const turn = reduceAiSdk([
      {
        type: 'tool-input-available',
        toolCallId: 'a',
        toolName: 'web_search',
        input: {},
      },
      {
        type: 'tool-output-available',
        toolCallId: 'a',
        output: { isError: true },
      },
      {
        type: 'tool-input-available',
        toolCallId: 'b',
        toolName: 'kb_search',
        input: {},
      },
      { type: 'tool-output-error', toolCallId: 'b', errorText: 'boom' },
      { type: 'tool-input-error', toolCallId: 'c', toolName: 'x', input: 1 },
      { type: 'text-delta', delta: 'ok' },
    ]);
    expect(turn.toolCalls.map((c) => c.error)).toEqual([true, true, true]);
    expect(turn.toolCalls[1].output).toBe('boom');
  });

  it('reports a data-operation error even when text streamed', () => {
    const turn = reduceAiSdk([
      { type: 'text-delta', delta: 'partial' },
      {
        type: 'data-operation',
        data: { type: 'error', message: 'model rejected' },
      },
    ]);
    expect(turn.error).toBe('agent error: model rejected');
  });

  it('reports AI SDK error chunks and empty finished replies', () => {
    expect(reduceAiSdk([{ type: 'error', errorText: 'x' }]).error).toBe(
      'stream error: x',
    );
    expect(reduceAiSdk([{ type: 'finish' }]).error).toBe('empty reply');
    expect(reduceAiSdk([null, { type: 'data-operation' }]).error).toBe(
      'stream ended early with no reply',
    );
  });

  it('names a tool call it saw no input for', () => {
    const turn = reduceAiSdk([
      { type: 'tool-output-available', output: 1 },
      { type: 'text-delta', delta: 'x' },
    ]);
    expect(turn.toolCalls[0].name).toBe('unknown');
  });
});
