import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import {
  KbRetrieveRequestSchema,
  type KbRetrieveResponse,
} from '@travel-agent/shared';
import { parse } from '../common/validation.js';
import { SearchTokenGuard } from '../search/search-token.guard.js';
import { KbService } from './kb.service.js';

/** `POST /api/kb/retrieve`: guest-visible passages from the travel knowledge base. */
@Controller('kb')
@UseGuards(SearchTokenGuard)
export class KbController {
  constructor(private readonly kb: KbService) {}

  @Post('retrieve')
  @HttpCode(200)
  retrieve(@Body() body: unknown): Promise<KbRetrieveResponse> {
    return this.kb.retrieve(parse(KbRetrieveRequestSchema, body));
  }
}
