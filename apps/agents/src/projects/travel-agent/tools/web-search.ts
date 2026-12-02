import { CredentialStoreType } from '@inkeep/agents-core';
import { credential, mcpTool } from '@inkeep/agents-sdk';
import { intakeApiUrl } from '../config';

/**
 * Inkeep's memory credential store reads `SEARCH_API_TOKEN` from the Inkeep
 * server's own env at run time and sends it as `Authorization: Bearer`. The
 * token is never stored in Inkeep's DB. It must match the API's value.
 */
const searchCredential = credential({
  id: 'travel-search-token',
  name: 'Travel search token',
  type: CredentialStoreType.memory,
  credentialStoreId: 'memory-default',
  retrievalParams: { key: 'SEARCH_API_TOKEN' },
});

/**
 * The Nest API's MCP server: `web_search` and `kb_search` (help articles).
 * Inkeep discovers both tools on push, so the API must be running with the
 * token set. Re-push after changing a tool's schema or description. The
 * planner gets the whole server; the intake selects `kb_search` only.
 */
export const webSearchTool = mcpTool({
  id: 'travel-search',
  name: 'Travel search',
  // Builder metadata only: the model sees the MCP server's tool descriptions
  // (WEB_SEARCH_TOOL_DESCRIPTION and KB_SEARCH_TOOL_DESCRIPTION in @travel-agent/shared).
  description: 'Web search and help articles for travel planning',
  serverUrl: `${intakeApiUrl}/api/mcp`,
  credential: searchCredential,
});
