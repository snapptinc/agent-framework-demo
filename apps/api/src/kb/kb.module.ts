import { BedrockAgentRuntimeClient } from '@aws-sdk/client-bedrock-agent-runtime';
import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SearchTokenGuard } from '../search/search-token.guard.js';
import { KbController } from './kb.controller.js';
import {
  BedrockKbRetriever,
  KB_RETRIEVER,
  offRetriever,
  type KbRetriever,
} from './kb.retriever.js';
import { KbService } from './kb.service.js';

/**
 * `KB_ID` turns retrieval on, in `KB_REGION` (default us-west-2), with the
 * default AWS credential chain. A Bedrock API key can't sign `Retrieve`, so the
 * pod needs role credentials.
 */
export function kbRetriever(config: ConfigService): KbRetriever {
  const logger = new Logger('Kb');
  const id = config.get<string>('KB_ID');
  if (!id) {
    logger.warn('KB_ID is unset; the knowledge base is off');
    return offRetriever;
  }
  const region = config.get<string>('KB_REGION') || 'us-west-2';
  logger.log(`Knowledge base: ${id} in ${region}`);
  return new BedrockKbRetriever(
    new BedrockAgentRuntimeClient({ region, maxAttempts: 2 }),
    id,
  );
}

@Module({
  controllers: [KbController],
  providers: [
    { provide: KB_RETRIEVER, useFactory: kbRetriever, inject: [ConfigService] },
    KbService,
    SearchTokenGuard,
  ],
})
export class KbModule {}
