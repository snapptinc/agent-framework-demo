import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BedrockKbRetriever } from './bedrock-kb.retriever.js';
import {
  KB_RETRIEVER,
  offRetriever,
  type KbRetriever,
} from './knowledge.retriever.js';
import { KnowledgeService } from './knowledge.service.js';

/**
 * Bedrock when `KB_ID` is set (in `KB_REGION`, default us-west-2), else `off`.
 * `off` keeps `kb_search` listed on the MCP server, but every call returns 503
 * and the agents answer with their fallback.
 */
export function knowledgeRetriever(config: ConfigService): KbRetriever {
  const kbId = config.get<string>('KB_ID') || undefined;
  const region = config.get<string>('KB_REGION') || 'us-west-2';
  const logger = new Logger('Knowledge');
  if (!kbId) {
    logger.warn('KB_ID is unset; help article search is off');
    return offRetriever;
  }
  logger.log(`Help article search: Bedrock KB ${kbId} in ${region}`);
  return new BedrockKbRetriever(kbId, region);
}

@Module({
  providers: [
    {
      provide: KB_RETRIEVER,
      useFactory: knowledgeRetriever,
      inject: [ConfigService],
    },
    KnowledgeService,
  ],
  exports: [KnowledgeService],
})
export class KnowledgeModule {}
