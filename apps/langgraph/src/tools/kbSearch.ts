import { tool } from '@langchain/core/tools';
import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import {
  KB_SEARCH_EVENT_TYPE,
  KB_SEARCH_TOOL_NAME,
  type KbPassage,
} from '@travel-agent/shared';
import { z } from 'zod';
import type { KbClient } from '../apiClient.js';
import { WITHHELD, type RetrievedTextGuard } from '../guardrail.js';

export const KB_UNAVAILABLE =
  "Our help articles are unavailable right now. Don't guess agency policies or fees; offer to pass the question to the Concierge Desk.";
export const KB_NO_MATCH = 'No help article matched.';
export const KB_MAX_RESULTS = 4;

/** What the play script reads from the ToolMessage artifact; the model never sees it. */
export interface KbArtifact {
  kb: { query: string; documentIds: string[]; error?: true };
}

/** Passages as the model sees them: titled, with the article id. */
export function formatPassages(passages: readonly KbPassage[]): string {
  if (!passages.length) return KB_NO_MATCH;
  return passages
    .map((p) => `### ${p.title} (${p.documentId})\n${p.text}`)
    .join('\n\n');
}

/**
 * The agency's help articles through the Nest API, which applies the guest
 * filter. Emits one `kb-search` custom event when done. Never throws: a
 * failure returns `KB_UNAVAILABLE` and the turn carries on. With a guard,
 * passages it withholds never reach the model.
 */
export function kbSearchTool(client: KbClient, guard?: RetrievedTextGuard) {
  return tool(
    async ({ query }, config): Promise<[string, KbArtifact]> => {
      const writer = (config as LangGraphRunnableConfig | undefined)?.writer;
      try {
        const { passages } = await client.retrieve({
          query,
          maxResults: KB_MAX_RESULTS,
        });
        const text = formatPassages(passages);
        const content =
          guard && passages.length
            ? await guard.check(text, 'kb_search')
            : text;
        const documentIds =
          content === WITHHELD ? [] : passages.map((p) => p.documentId);
        writer?.({
          type: KB_SEARCH_EVENT_TYPE,
          mode: 'tool',
          state: 'done',
          documentIds,
        });
        return [content, { kb: { query, documentIds } }];
      } catch (err) {
        console.warn(
          `kb_search failed: ${err instanceof Error ? err.name : 'error'}`,
        );
        writer?.({ type: KB_SEARCH_EVENT_TYPE, mode: 'tool', state: 'error' });
        return [
          KB_UNAVAILABLE,
          { kb: { query, documentIds: [], error: true } },
        ];
      }
    },
    {
      name: KB_SEARCH_TOOL_NAME,
      description:
        "Search Snapaway Travel's own help articles: our fees, deposits and payments, changes and cancellations, refunds, tours and cruises, baggage, insurance referrals, entry documents, accessibility and privacy. Use it for any question about our policies or prices. Not for destination facts, events or live availability; use web_search for those.",
      responseFormat: 'content_and_artifact',
      schema: z.object({
        query: z
          .string()
          .describe(
            'The policy question in plain words, e.g. "planning fee for a trip to 4 countries"',
          ),
      }),
    },
  );
}
