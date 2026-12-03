import { reduceLangGraph } from './langgraph.js';

const guest = (content: string) => ({ type: 'human', content });
const values = (
  messages: unknown[],
  widgets: Record<string, unknown> = {},
) => ({
  event: 'values',
  json: { messages, widgets },
});
const picker = {
  name: 'InterestPicker',
  props: { prompt: 'What should Lisbon focus on?', extras: [], selected: [] },
};

describe('reduceLangGraph', () => {
  it('reads only the messages after the last guest message', () => {
    const turn = reduceLangGraph([
      values([
        guest('Lisbon'),
        { type: 'ai', content: 'Earlier reply.' },
        guest('A food tour'),
        { type: 'ai', content: [{ type: 'text', text: 'Lovely.' }] },
      ]),
    ]);
    expect(turn).toEqual({ text: 'Lovely.', components: [], toolCalls: [] });
  });

  it('reads a resumed turn from the guest words added after the widget answer', () => {
    const turn = reduceLangGraph([
      values(
        [
          guest('A food tour'),
          {
            type: 'ai',
            content: 'Pick a few.',
            tool_calls: [
              { id: 'w1', name: 'suggest_interests', args: { prompt: 'p' } },
            ],
          },
          { type: 'tool', tool_call_id: 'w1', content: 'Food, wine' },
          guest('Food, wine'),
          { type: 'ai', content: 'Here is your trip brief.' },
        ],
        { w1: picker },
      ),
    ]);
    expect(turn).toEqual({
      text: 'Here is your trip brief.',
      components: [],
      toolCalls: [],
    });
  });

  it('reports widget calls as components, not tool calls', () => {
    const turn = reduceLangGraph([
      { event: 'messages', json: [{ type: 'AIMessageChunk', content: 'x' }] },
      values(
        [
          guest('A food tour'),
          {
            type: 'ai',
            content: 'Pick a few.',
            tool_calls: [
              { id: 'w1', name: 'suggest_interests', args: { prompt: 'p' } },
            ],
          },
        ],
        { w1: picker },
      ),
    ]);
    expect(turn.text).toBe('Pick a few.');
    expect(turn.components).toEqual([picker]);
    expect(turn.toolCalls).toEqual([]);
  });

  it('skips a widget the agent was told it could not show, and its line', () => {
    const turn = reduceLangGraph([
      values(
        [
          guest('Food'),
          {
            type: 'ai',
            content: 'Here is your trip brief.',
            tool_calls: [{ id: 'w2', name: 'present_brief', args: {} }],
          },
          {
            type: 'tool',
            tool_call_id: 'w2',
            content: 'Not shown: one widget per reply.',
          },
          { type: 'ai', content: 'Anything else?' },
        ],
        { w2: picker },
      ),
    ]);
    expect(turn.text).toBe('Anything else?');
    expect(turn.components).toEqual([]);
  });

  it('pairs each lookup with its input and parsed result, and joins the text', () => {
    const turn = reduceLangGraph([
      values([
        guest('Fees and events?'),
        {
          type: 'ai',
          content: 'Let me check.',
          tool_calls: [
            { id: 's1', name: 'web_search', args: { query: 'Lisbon June' } },
            { id: 'k1', name: 'kb_search', args: { query: 'planning fee' } },
          ],
        },
        {
          type: 'tool',
          tool_call_id: 's1',
          name: 'web_search',
          content: '{"results":[{"title":"A"}]}',
        },
        {
          type: 'tool',
          tool_call_id: 'k1',
          name: 'kb_search',
          status: 'error',
          content: 'Our help articles are unavailable right now.',
        },
        { type: 'ai', content: 'Here you go.' },
      ]),
    ]);
    expect(turn.text).toBe('Let me check.\n\nHere you go.');
    expect(turn.toolCalls).toEqual([
      {
        name: 'web_search',
        rawName: 'web_search',
        input: { query: 'Lisbon June' },
        output: { results: [{ title: 'A' }] },
      },
      {
        name: 'kb_search',
        rawName: 'kb_search',
        input: { query: 'planning fee' },
        output: 'Our help articles are unavailable right now.',
        error: true,
      },
    ]);
  });

  it('uses the last values event of the run', () => {
    const turn = reduceLangGraph([
      values([guest('Hi')]),
      values([guest('Hi'), { type: 'ai', content: 'Hello.' }]),
    ]);
    expect(turn.text).toBe('Hello.');
  });

  it('skips the interrupt-only values event a widget run ends with', () => {
    const turn = reduceLangGraph([
      values([guest('Hi'), { type: 'ai', content: 'Hello.' }]),
      {
        event: 'values',
        json: { __interrupt__: [{ value: { toolCallId: 'w1' } }] },
      },
    ]);
    expect(turn.text).toBe('Hello.');
    expect(turn.error).toBeUndefined();
  });

  it('fails the turn on an error event or a run with no values', () => {
    expect(
      reduceLangGraph([
        values([guest('Hi')]),
        { event: 'error', json: { message: 'boom' } },
      ]).error,
    ).toBe('stream error: {"message":"boom"}');
    expect(reduceLangGraph([]).error).toBe('empty stream');
  });
});
