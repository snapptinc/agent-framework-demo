import { z } from 'zod';

/**
 * Help article search over the agency's Bedrock knowledge base, shared by the
 * Nest API (which serves it over REST and MCP) and the agents that call it.
 * Parlant mirrors the response as a pydantic model in
 * `apps/parlant/travel_agent/search_client.py`.
 *
 * The request has no filter or visibility field on purpose: the API always
 * filters to public articles, and no caller can change that.
 */

export const KbSearchRequestSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2)
    .max(300)
    .describe(
      'The guest\'s question about our agency\'s own policies, in plain words, e.g. "fee for cancelling a booking 7 days before departure"',
    ),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(5)
    .default(3)
    .describe('1 to 5 passages. Defaults to 3.'),
});

export const KbPassageSchema = z.object({
  /** The article id, like `A13`. */
  sourceId: z.string(),
  title: z.string(),
  category: z.string().optional(),
  /** ISO date (`2026-03-01`) the article took effect. */
  effective: z.string().optional(),
  score: z.number(),
  /** Trimmed to PASSAGE_MAX_CHARS. */
  text: z.string(),
});

export const KbSearchResponseSchema = z.object({
  query: z.string(),
  /** ISO timestamp. */
  retrievedAt: z.string(),
  passages: z.array(KbPassageSchema),
});

export type KbSearchRequest = z.input<typeof KbSearchRequestSchema>;
export type KbPassage = z.infer<typeof KbPassageSchema>;
export type KbSearchResponse = z.infer<typeof KbSearchResponseSchema>;

export const PASSAGE_MAX_CHARS = 4000;

/** The MCP tool name, and the Parlant and LangGraph tools' names. */
export const KB_SEARCH_TOOL_NAME = 'kb_search';

/**
 * The one canonical tool description. The MCP server registers it, LangGraph
 * uses it, and Parlant's `kb_search` docstring mirrors it.
 */
export const KB_SEARCH_TOOL_DESCRIPTION =
  "Search SnapAway's own help articles for our policies: booking and cancellation fees, payment schedules, refunds, baggage, flight disruptions, travel insurance, hotel and car rental terms. Returns passages with a title and an article id (like A13). Use it only for questions about how our agency works, never for destination facts. Cite the article title and id you relied on. If no passage answers the question, say you couldn't find it and suggest the guest confirm with our team.";
