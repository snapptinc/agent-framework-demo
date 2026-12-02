import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import AnthropicBedrock from '@anthropic-ai/bedrock-sdk';
import {
  APIConnectionError,
  APIError,
  APIUserAbortError,
} from '@anthropic-ai/sdk';
import type { MessageCreateParams } from '@anthropic-ai/sdk/resources/messages';
import {
  Body,
  Controller,
  Headers,
  Inject,
  Logger,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { ProxyTokenGuard } from './bedrock-proxy.guards.js';

export const BEDROCK_CLIENT = Symbol('BEDROCK_CLIENT');

export const BEDROCK_MODEL_IDS = {
  'claude-sonnet-5-5': 'us.anthropic.claude-sonnet-5-5',
  'claude-haiku-5-5': 'us.anthropic.claude-haiku-5-5',
} as const;

type ProxyModel = keyof typeof BEDROCK_MODEL_IDS;

const ProxyRequestSchema = z.looseObject({
  model: z.enum(
    Object.keys(BEDROCK_MODEL_IDS) as [ProxyModel, ...ProxyModel[]],
  ),
});

const FORWARDED_BETAS = new Set(['fine-grained-tool-streaming-2025-05-14']);

const CREDENTIALS_FAILED = 'Failed to resolve AWS credentials';

const CREDENTIALS_HINT =
  'AWS credentials in the API pod are missing or expired. Run: aws sso login --profile workload-dev, then make aws-refresh';

const AUTH_ERROR_TYPES: Record<number, string> = {
  401: 'authentication_error',
  403: 'permission_error',
};

interface ProxyError {
  status: number;
  type: string;
  message: string;
  logType?: string;
  hint?: boolean;
}

/**
 * Anthropic Messages API passthrough to Bedrock, so Inkeep's `anthropic`
 * provider can run on Bedrock by changing only its base URL. Inkeep sends a
 * proxy token, never AWS credentials; only this process signs Bedrock calls.
 * Incoming headers are not forwarded; of the `anthropic-beta` values, only
 * those in `FORWARDED_BETAS` reach Bedrock. Fine-grained tool streaming is
 * kept because Inkeep reads its intake widgets from streamed tool input and
 * expects the chunking the Anthropic API gives with that beta.
 */
@Controller('bedrock/v1')
@UseGuards(ProxyTokenGuard)
export class BedrockProxyController {
  private readonly logger = new Logger('BedrockProxy');

  constructor(
    @Inject(BEDROCK_CLIENT) private readonly client: AnthropicBedrock,
  ) {}

  @Post('messages')
  async messages(
    @Body() body: unknown,
    @Headers('anthropic-beta') betaHeader: string | undefined,
    @Res() reply: FastifyReply,
  ) {
    const parsed = ProxyRequestSchema.safeParse(body);
    if (!parsed.success) {
      const fields = parsed.error.issues
        .map((i) => i.path.join('.'))
        .join(', ');
      return this.sendError(reply, {
        status: 400,
        type: 'invalid_request_error',
        message: `Invalid or unsupported fields: ${fields}. Allowed models: ${Object.keys(BEDROCK_MODEL_IDS).join(', ')}`,
      });
    }

    const abort = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableFinished) abort.abort();
    });

    const model = parsed.data.model;
    const betas = forwardedBetas(betaHeader);
    const params = {
      ...toBedrockParams(parsed.data),
      model: BEDROCK_MODEL_IDS[model],
      ...(betas.length > 0 && { anthropic_beta: betas }),
    };
    try {
      const upstream = await this.client.messages
        .create(params as unknown as MessageCreateParams, {
          signal: abort.signal,
        })
        .asResponse();
      return this.sendUpstream(reply, upstream, model);
    } catch (err) {
      if (err instanceof APIUserAbortError || abort.signal.aborted) return;
      return this.sendError(reply, toProxyError(err), model);
    }
  }

  private sendUpstream(reply: FastifyReply, upstream: Response, model: string) {
    const contentType =
      upstream.headers.get('content-type') ?? 'application/json';
    reply.code(upstream.status).header('content-type', contentType);
    const requestId = upstream.headers.get('x-amzn-requestid');
    if (requestId) reply.header('x-amzn-requestid', requestId);
    if (contentType.includes('text/event-stream')) {
      reply
        .header('cache-control', 'no-cache, no-transform')
        .header('x-accel-buffering', 'no');
    }
    if (!upstream.body) return reply.send();

    const stream = Readable.fromWeb(upstream.body as NodeWebReadableStream);
    stream.on('error', () =>
      this.logger.warn(
        `bedrock stream failed mid-response model=${model} error_type=bedrock_upstream_error aws_request_id=${requestId ?? ''}`,
      ),
    );
    return reply.send(stream);
  }

  private sendError(reply: FastifyReply, error: ProxyError, model = '') {
    const hint = error.hint ? ` hint="${CREDENTIALS_HINT}"` : '';
    this.logger.warn(
      `bedrock proxy error status=${error.status} model=${model} error_type=${error.logType ?? error.type}${hint}`,
    );
    return reply
      .code(error.status)
      .header('content-type', 'application/json')
      .send({
        type: 'error',
        error: { type: error.type, message: error.message },
      });
  }
}

function toProxyError(err: unknown): ProxyError {
  if (
    err instanceof APIConnectionError &&
    err.message.startsWith(CREDENTIALS_FAILED)
  ) {
    return {
      status: 401,
      type: 'authentication_error',
      message: CREDENTIALS_HINT,
      logType: 'aws_credentials_unavailable',
      hint: true,
    };
  }
  if (err instanceof APIError && err.status) {
    const body = err.error as
      | { message?: string; error?: { type?: string; message?: string } }
      | undefined;
    return {
      status: err.status,
      type: body?.error?.type ?? AUTH_ERROR_TYPES[err.status] ?? 'api_error',
      message: body?.error?.message ?? body?.message ?? err.message,
      hint: err.status in AUTH_ERROR_TYPES,
    };
  }
  return {
    status: 502,
    type: 'api_error',
    message: 'Bedrock unreachable',
    logType: 'bedrock_upstream_error',
  };
}

/**
 * The SDK sends API version 2026-10-21, which rejects sampling parameters,
 * and the 5.5 models already reject non-default values, so dropping them
 * changes nothing the model would have accepted.
 */
export function toBedrockParams(
  request: Record<string, unknown>,
): Record<string, unknown> {
  const {
    temperature: _t,
    top_p: _p,
    top_k: _k,
    anthropic_beta: _b,
    ...rest
  } = request;
  return rest;
}

export function forwardedBetas(header: string | undefined): string[] {
  return (header ?? '')
    .split(',')
    .map((beta) => beta.trim())
    .filter((beta) => FORWARDED_BETAS.has(beta));
}
