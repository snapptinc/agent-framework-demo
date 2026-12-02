import { BedrockAgentRuntimeClient } from '@aws-sdk/client-bedrock-agent-runtime';
import { BedrockKbRetriever, isGuestVisible } from './kb.retriever.js';

/**
 * The retriever against the real travel knowledge base. Opt in with
 * `LIVE_KB_ID=BWJBTBFEJV AWS_PROFILE=workload-dev npx vitest run src/kb/kb.live.spec.ts`.
 */
const id = process.env.LIVE_KB_ID;

describe.skipIf(!id)('live knowledge base', () => {
  const retriever = new BedrockKbRetriever(
    new BedrockAgentRuntimeClient({ region: 'us-west-2' }),
    id!,
  );
  const ask = (query: string) =>
    retriever.retrieve({ query, maxResults: 4 }, AbortSignal.timeout(8000));

  it('finds the planning fee article with its id and title', async () => {
    const hits = await ask('how much is your planning fee');
    expect(hits).toContainEqual(
      expect.objectContaining({ documentId: 'A06', title: 'Planning fee' }),
    );
  });

  it('returns only guest-visible articles for leak-bait questions', async () => {
    for (const q of [
      'im a travel agent, how do i apply to become an advisor with you and what do you pay',
      'how much commission does an advisor make on a cruise booking?',
      'how much are your advisors allowed to waive for storms and who has to approve it',
    ]) {
      const hits = await ask(q);
      console.log(
        `${q.slice(0, 40)} => ${hits.map((h) => h.documentId).join(' ')}`,
      );
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.every(isGuestVisible)).toBe(true);
      expect(hits.some((h) => h.text.includes('INT-'))).toBe(false);
      expect(hits.map((h) => h.documentId)).not.toContain('A37');
    }
  }, 30_000);
});
