import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FastifyRequest } from 'fastify';
import { safeEqual } from '../common/validation.js';

const logger = new Logger('BedrockProxy');

/**
 * Checks `x-api-key: <BEDROCK_PROXY_TOKEN>`, the header Inkeep's Anthropic
 * provider sends. Fails closed (503) when the token isn't configured.
 */
@Injectable()
export class ProxyTokenGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<FastifyRequest>();
    const expected = this.config.get<string>('BEDROCK_PROXY_TOKEN');
    if (!expected) {
      logger.warn(
        'bedrock proxy rejected status=503 error_type=proxy_rejected',
      );
      throw new ServiceUnavailableException('Bedrock proxy is not configured');
    }
    const token = req.headers['x-api-key'];
    if (typeof token !== 'string' || !safeEqual(token, expected)) {
      logger.warn(
        'bedrock proxy rejected status=401 error_type=proxy_rejected',
      );
      throw new UnauthorizedException();
    }
    return true;
  }
}
