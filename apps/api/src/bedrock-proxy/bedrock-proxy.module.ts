import AnthropicBedrock from '@anthropic-ai/bedrock-sdk';
import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BEDROCK_CLIENT,
  BedrockProxyController,
} from './bedrock-proxy.controller.js';
import { ProxyTokenGuard } from './bedrock-proxy.guards.js';

function bedrockClient(config: ConfigService): AnthropicBedrock {
  const awsRegion = config.get<string>('AWS_REGION', 'us-west-2');
  new Logger('BedrockProxy').log(
    `bedrock proxy enabled aws_region=${awsRegion}`,
  );
  return new AnthropicBedrock({
    awsRegion,
    apiKey: null,
    maxRetries: 0,
    timeout: 600_000,
  });
}

@Module({
  controllers: [BedrockProxyController],
  providers: [
    {
      provide: BEDROCK_CLIENT,
      useFactory: bedrockClient,
      inject: [ConfigService],
    },
    ProxyTokenGuard,
  ],
})
export class BedrockProxyModule {}
