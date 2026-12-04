import { createHash } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  KbRetrieveRequest,
  KbRetrieveResponse,
} from '@travel-agent/shared';
import {
  KB_RETRIEVER,
  KbRetrieverError,
  isGuestVisible,
  type KbRetriever,
} from './kb.retriever.js';

const RETRIEVE_TIMEOUT_MS = 8000;
const PASSAGE_MAX_CHARS = 1500;

/**
 * Knowledge base lookups for any backend. Hits that fail the guest filter are
 * dropped here as well as at Bedrock, and the drop is logged.
 *
 * Logs never carry the query or passage text: only the query's length and an
 * 8-char sha256 prefix, and on failure the AWS error name.
 */
@Injectable()
export class KbService {
  private readonly logger = new Logger('Kb');

  constructor(@Inject(KB_RETRIEVER) private readonly retriever: KbRetriever) {}

  async retrieve(
    req: Required<KbRetrieveRequest>,
  ): Promise<KbRetrieveResponse> {
    const started = Date.now();
    const tag = `len=${req.query.length} q=${hash(req.query)}`;
    if (!this.retriever.enabled) {
      this.logger.warn(`kb off ${tag}`);
      throw new ServiceUnavailableException('The knowledge base is turned off');
    }
    let hits;
    try {
      hits = await this.retriever.retrieve(
        req,
        AbortSignal.timeout(RETRIEVE_TIMEOUT_MS),
      );
    } catch (err) {
      const name = err instanceof KbRetrieverError ? err.awsName : 'unknown';
      this.logger.warn(
        `kb error aws_error=${name} ${tag} ms=${Date.now() - started}`,
      );
      throw new ServiceUnavailableException(
        'The knowledge base is unavailable',
      );
    }
    const passages = hits.filter(isGuestVisible).map((h) => ({
      documentId: h.documentId,
      title: h.title,
      text: h.text.slice(0, PASSAGE_MAX_CHARS),
      score: h.score,
    }));
    const dropped = hits.length - passages.length;
    const line = `kb ok ${tag} results=${passages.length} dropped=${dropped} ms=${Date.now() - started}`;
    if (dropped) this.logger.warn(line);
    else this.logger.log(line);
    return { passages };
  }
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 8);
}
