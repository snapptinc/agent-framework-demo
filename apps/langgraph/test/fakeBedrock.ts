import type {
  BedrockRuntimeClient,
  ConverseStreamCommandInput,
  ConverseStreamOutput,
} from '@aws-sdk/client-bedrock-runtime';

export type Turn = ConverseStreamOutput[];

const hasToolBlocks = (input: ConverseStreamCommandInput) =>
  (input.messages ?? []).some((m) =>
    (m.content ?? []).some((b) => 'toolUse' in b || 'toolResult' in b),
  );

/**
 * A Bedrock runtime client that answers each ConverseStream call with the next
 * queued turn, records every request's input, and rejects what Bedrock rejects
 * (checked live): tool blocks without a `toolConfig`, or a first message that
 * isn't the user's.
 */
export function fakeBedrockClient(...turns: Turn[]) {
  const inputs: ConverseStreamCommandInput[] = [];
  const client = {
    send: async (command: { input: ConverseStreamCommandInput }) => {
      const input = structuredClone(command.input);
      inputs.push(input);
      if (hasToolBlocks(input) && !input.toolConfig)
        throw Object.assign(
          new Error(
            'The toolConfig field must be defined when using toolUse and toolResult content blocks.',
          ),
          { name: 'ValidationException' },
        );
      if (input.messages?.[0]?.role !== 'user')
        throw Object.assign(
          new Error('A conversation must start with a user message.'),
          {
            name: 'ValidationException',
          },
        );
      const turn = turns.shift();
      if (!turn) throw new Error('fakeBedrockClient: no turn queued');
      return {
        stream: (async function* () {
          yield* turn;
        })(),
      };
    },
  };
  return { client: client as unknown as BedrockRuntimeClient, inputs };
}

const usage = (cacheRead = 0, cacheWrite = 0): ConverseStreamOutput => ({
  metadata: {
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadInputTokens: cacheRead,
      cacheWriteInputTokens: cacheWrite,
      totalTokens: 15 + cacheRead + cacheWrite,
    },
    metrics: { latencyMs: 1 },
  },
});

/** A turn that thinks, signs the thought, then calls one tool. */
export function reasoningThenTool(
  name: string,
  input: Record<string, unknown>,
  { id = 't1', signature = 'sig-1', thought = 'Check June.' } = {},
): Turn {
  return [
    { messageStart: { role: 'assistant' } },
    {
      contentBlockDelta: {
        contentBlockIndex: 0,
        delta: { reasoningContent: { text: thought } },
      },
    },
    {
      contentBlockDelta: {
        contentBlockIndex: 0,
        delta: { reasoningContent: { signature } },
      },
    },
    { contentBlockStop: { contentBlockIndex: 0 } },
    {
      contentBlockStart: {
        contentBlockIndex: 1,
        start: { toolUse: { toolUseId: id, name } },
      },
    },
    {
      contentBlockDelta: {
        contentBlockIndex: 1,
        delta: { toolUse: { input: JSON.stringify(input) } },
      },
    },
    { contentBlockStop: { contentBlockIndex: 1 } },
    { messageStop: { stopReason: 'tool_use' } },
    usage(100, 7),
  ];
}

/** A plain text turn, streamed in the given pieces. */
export function textTurn(...pieces: string[]): Turn {
  return [
    { messageStart: { role: 'assistant' } },
    ...pieces.map((text): ConverseStreamOutput => ({
      contentBlockDelta: { contentBlockIndex: 0, delta: { text } },
    })),
    { contentBlockStop: { contentBlockIndex: 0 } },
    { messageStop: { stopReason: 'end_turn' } },
    usage(120, 0),
  ];
}

/** The turn Bedrock streams when a guardrail blocks: its canned message, then the stop reason. */
export function guardrailTurn(message: string): Turn {
  return [
    { messageStart: { role: 'assistant' } },
    { contentBlockDelta: { contentBlockIndex: 0, delta: { text: message } } },
    { contentBlockStop: { contentBlockIndex: 0 } },
    { messageStop: { stopReason: 'guardrail_intervened' } },
    usage(0, 0),
  ];
}
