import {
  KB_SEARCH_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
} from '@travel-agent/shared';
import { describe, expect, it } from 'vitest';
import { travelAgent } from './travel-agent';

async function selectedTools(
  subAgentId: string,
): Promise<string[] | null | undefined> {
  const definition = await travelAgent.toFullAgentDefinition();
  const sub = definition.subAgents[subAgentId] as {
    canUse?: { toolId: string; toolSelection?: string[] | null }[];
  };
  return sub.canUse?.find((t) => t.toolId === 'travel-search')?.toolSelection;
}

describe('travel agent tool selection', () => {
  it('lets the planner call web_search and kb_search', async () => {
    expect(await selectedTools('travel-planner')).toEqual(
      expect.arrayContaining([WEB_SEARCH_TOOL_NAME, KB_SEARCH_TOOL_NAME]),
    );
  });

  it('keeps intake on kb_search only', async () => {
    expect(await selectedTools('trip-intake')).toEqual([KB_SEARCH_TOOL_NAME]);
  });
});
