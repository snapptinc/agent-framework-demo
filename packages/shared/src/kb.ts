import { z } from 'zod';

/**
 * Retrieval from the travel knowledge base (a Bedrock knowledge base) through the
 * API's `POST /api/kb/retrieve`, for any backend. The API applies the guest
 * filter, so callers only ever see public, active, customer-facing articles.
 */
export const KbRetrieveRequestSchema = z.object({
  query: z.string().trim().min(2).max(500),
  maxResults: z.number().int().min(1).max(8).default(4),
});
export type KbRetrieveRequest = z.input<typeof KbRetrieveRequestSchema>;

export const KbPassageSchema = z.object({
  /** The article id, such as `A06`. */
  documentId: z.string(),
  title: z.string(),
  text: z.string(),
  score: z.number().optional(),
});
export type KbPassage = z.infer<typeof KbPassageSchema>;

export const KbRetrieveResponseSchema = z.object({
  passages: z.array(KbPassageSchema),
});
export type KbRetrieveResponse = z.infer<typeof KbRetrieveResponseSchema>;

export const KB_SEARCH_TOOL_NAME = 'kb_search';
/** The custom stream event a KB lookup emits, as the tool or as the graph node. */
export const KB_SEARCH_EVENT_TYPE = 'kb-search';
