import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SpanKind, SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import {
  KbSearchRequestSchema,
  type KbPassage,
  type KbSearchResponse,
  type SearchClient,
} from '@travel-agent/shared';
import {
  KB_RETRIEVER,
  KbError,
  type KbErrorType,
  type KbRetriever,
  type RetrievedPassage,
} from './knowledge.retriever.js';

const RETRIEVE_TIMEOUT_MS = 8000;
const CREDENTIALS_HINT = 'hint="aws sso login, then make aws-refresh"';

/**
 * Help article search. Only public articles leave this service: the retriever
 * filters at Bedrock, and anything not marked public is dropped here as well.
 *
 * Logs and spans never carry the raw query (guests may put personal details in
 * a question), passage text, AWS messages or credentials: only the query's
 * length and an 8-char sha256 prefix, the ids and scores returned, and an
 * error category.
 */
@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger('Knowledge');
  private readonly kbId: string;

  constructor(
    @Inject(KB_RETRIEVER) private readonly retriever: KbRetriever,
    config: ConfigService,
  ) {
    this.kbId = config.get<string>('KB_ID') ?? '';
  }

  async search(
    input: unknown,
    client: SearchClient,
  ): Promise<KbSearchResponse> {
    const parsed = KbSearchRequestSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const req = parsed.data;
    const qHash = hash(req.query);
    const tag = `client=${client} len=${req.query.length} q=${qHash}`;

    if (!this.retriever.enabled) {
      this.logger.warn(`kb off ${tag}`);
      throw new ServiceUnavailableException(
        'Help article search is turned off',
      );
    }

    const started = Date.now();
    return trace
      .getTracer('travel-agent-api')
      .startActiveSpan(
        'kb.retrieve',
        { kind: SpanKind.INTERNAL },
        async (span) => {
          span.setAttributes({
            'openinference.span.kind': 'RETRIEVER',
            'kb.id': this.kbId,
            'kb.client': client,
            'kb.filter': 'visibility=public',
            'kb.query.length': req.query.length,
            'kb.query.hash': qHash,
          });
          try {
            let retrieved: RetrievedPassage[];
            try {
              retrieved = await this.retriever.retrieve(
                req,
                AbortSignal.timeout(RETRIEVE_TIMEOUT_MS),
              );
            } catch (err) {
              const type: KbErrorType =
                err instanceof KbError ? err.type : 'aws_error';
              span.setAttribute('error.type', type);
              span.setStatus({ code: SpanStatusCode.ERROR });
              this.logger.warn(
                `kb error type=${type} ${tag} ms=${Date.now() - started}${type === 'credentials' ? ` ${CREDENTIALS_HINT}` : ''}`,
              );
              throw new ServiceUnavailableException(
                'Help article search is unavailable',
              );
            }

            const passages = retrieved
              .filter((p) => p.visibility === 'public')
              .map(withoutVisibility);
            const dropped = retrieved.length - passages.length;
            recordResults(span, passages, dropped);
            this.logger.log(
              `kb ok ${tag} passages=${passages.length} dropped=${dropped} ms=${Date.now() - started}`,
            );
            return {
              query: req.query,
              retrievedAt: new Date().toISOString(),
              passages,
            };
          } finally {
            span.end();
          }
        },
      );
  }
}

function withoutVisibility(passage: RetrievedPassage): KbPassage {
  const { visibility, ...rest } = passage;
  void visibility;
  return rest;
}

function recordResults(span: Span, passages: KbPassage[], dropped: number) {
  span.setAttributes({
    'kb.results.count': passages.length,
    'kb.results.dropped': dropped,
  });
  passages.forEach((p, i) => {
    const prefix = `retrieval.documents.${i}.document`;
    span.setAttributes({
      [`${prefix}.id`]: p.sourceId,
      [`${prefix}.score`]: p.score,
      [`${prefix}.metadata`]: JSON.stringify({
        title: p.title,
        category: p.category,
      }),
    });
  });
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 8);
}
