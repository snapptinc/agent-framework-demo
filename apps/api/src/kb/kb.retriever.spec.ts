import type { RetrieveCommand } from '@aws-sdk/client-bedrock-agent-runtime';
import {
  BedrockKbRetriever,
  GUEST_FILTER,
  KbRetrieverError,
  isGuestVisible,
} from './kb.retriever.js';

const hit = (
  metadata: Record<string, unknown>,
  text = 'Fee text',
  score = 0.8,
) => ({
  content: { text },
  score,
  metadata,
});

function fakeClient(response: unknown) {
  const commands: RetrieveCommand[] = [];
  const client = {
    send: vi.fn(async (command: RetrieveCommand) => {
      commands.push(command);
      if (response instanceof Error) throw response;
      return response;
    }),
  };
  return { client, commands };
}

describe('BedrockKbRetriever', () => {
  it('sends a managed search with the guest filter and the result count', async () => {
    const { client, commands } = fakeClient({ retrievalResults: [] });
    await new BedrockKbRetriever(client, 'KB1').retrieve(
      { query: 'refund', maxResults: 3 },
      new AbortController().signal,
    );
    expect(commands[0].input).toEqual({
      knowledgeBaseId: 'KB1',
      retrievalQuery: { text: 'refund' },
      retrievalConfiguration: {
        managedSearchConfiguration: {
          numberOfResults: 3,
          filter: GUEST_FILTER,
        },
      },
    });
    expect(GUEST_FILTER).toEqual({
      andAll: [
        { equals: { key: 'status', value: 'active' } },
        { equals: { key: 'visibility', value: 'public' } },
        { listContains: { key: 'audience', value: 'customer' } },
      ],
    });
  });

  it('maps hits to article id, title, text, score and the filter tags', async () => {
    const { client } = fakeClient({
      retrievalResults: [
        hit({
          source_id: 'A06',
          title: 'Planning fee',
          status: 'active',
          visibility: 'public',
          audience: ['customer'],
          _source_uri: 's3://b/articles/A06.md',
        }),
        hit({ _source_uri: 's3://b/articles/A14.md' }, 'Refund text', 0.5),
        hit({}, 'No metadata', 0.1),
      ],
    });
    const hits = await new BedrockKbRetriever(client, 'KB1').retrieve(
      { query: 'fee', maxResults: 4 },
      new AbortController().signal,
    );
    expect(hits).toEqual([
      {
        documentId: 'A06',
        title: 'Planning fee',
        text: 'Fee text',
        score: 0.8,
        status: 'active',
        visibility: 'public',
        audience: ['customer'],
      },
      expect.objectContaining({
        documentId: 'A14',
        title: 'A14',
        text: 'Refund text',
      }),
      expect.objectContaining({ documentId: 'unknown', title: 'unknown' }),
    ]);
  });

  it('turns an AWS error into its name only', async () => {
    const { client } = fakeClient(
      Object.assign(new Error('User arn:aws:sts::123 is not authorized'), {
        name: 'AccessDeniedException',
      }),
    );
    const err = await new BedrockKbRetriever(client, 'KB1')
      .retrieve({ query: 'fee', maxResults: 4 }, new AbortController().signal)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KbRetrieverError);
    expect((err as KbRetrieverError).awsName).toBe('AccessDeniedException');
    expect((err as Error).message).not.toContain('arn:aws');
  });
});

describe('isGuestVisible', () => {
  const base = { documentId: 'A', title: 'A', text: '' };
  it('passes only active, public, customer-facing articles', () => {
    const ok = {
      ...base,
      status: 'active',
      visibility: 'public',
      audience: ['customer', 'staff'],
    };
    expect(isGuestVisible(ok)).toBe(true);
    expect(isGuestVisible({ ...ok, visibility: 'internal' })).toBe(false);
    expect(isGuestVisible({ ...ok, status: 'deprecated' })).toBe(false);
    expect(isGuestVisible({ ...ok, audience: ['staff'] })).toBe(false);
    expect(isGuestVisible(base)).toBe(false);
  });
});
