import { tool } from '@langchain/core/tools';
import {
  KB_SEARCH_TOOL_DESCRIPTION,
  KB_SEARCH_TOOL_NAME,
} from '@travel-agent/shared';
import { z } from 'zod';
import type { SearchClient } from '../apiClient.js';

export const KB_UNAVAILABLE =
  "Our help articles are unavailable right now. Don't guess our policies: tell the guest you can't check right now and suggest they confirm with our team.";

/**
 * Help article search through the Nest API, for the intake and the planner.
 * Returns plain text (no artifact or custom event: the app doesn't show it).
 * Never throws: any failure returns the fallback and the turn carries on.
 */
export function kbSearchTool(client: SearchClient) {
  return tool(
    async ({ query, max_results }): Promise<string> => {
      try {
        const response = await client.kb({
          query,
          maxResults: Math.max(1, Math.min(5, max_results ?? 3)),
        });
        return JSON.stringify(response);
      } catch (err) {
        console.warn(
          `kb_search failed: ${err instanceof Error ? err.name : 'error'}`,
        );
        return KB_UNAVAILABLE;
      }
    },
    {
      name: KB_SEARCH_TOOL_NAME,
      description: KB_SEARCH_TOOL_DESCRIPTION,
      schema: z.object({
        query: z
          .string()
          .describe(
            'The guest\'s question about our agency\'s own policies, in plain words, e.g. "fee for cancelling a booking 7 days before departure"',
          ),
        max_results: z
          .number()
          .int()
          .optional()
          .describe('1 to 5 passages. Defaults to 3.'),
      }),
    },
  );
}
