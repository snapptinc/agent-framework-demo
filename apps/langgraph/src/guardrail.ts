import {
  ApplyGuardrailCommand,
  BedrockRuntimeClient,
  type ApplyGuardrailCommandOutput,
} from '@aws-sdk/client-bedrock-runtime';
import {
  SpanKind,
  SpanStatusCode,
  trace,
  type Tracer,
} from '@opentelemetry/api';
import type { Config } from './config.js';

export const GUARDRAIL_SCOPE = 'travel-agent.guardrail';

export const WITHHELD =
  "These results were withheld by the content guard. Don't repeat or guess at them; answer from general knowledge and tell the guest what to verify.";

/** Stands in for a guest message the model guardrail blocked, so later turns don't send it again. */
export const BLOCKED_GUEST_MESSAGE = '[Message removed by the content guard]';

export type RetrievedSource = 'web_search' | 'kb_search' | 'kb_retrieve';

/** Checks text the model is about to read; returns it unchanged, or `WITHHELD`. */
export interface RetrievedTextGuard {
  check(text: string, source: RetrievedSource): Promise<string>;
}

/** Every policy entry Bedrock blocked, as `policy:name` (or `policy:type` when it has no name), from an ApplyGuardrail assessment. */
export function blockedPolicies(
  assessments: ApplyGuardrailCommandOutput['assessments'],
): string[] {
  const found: string[] = [];
  const walk = (node: unknown, policy: string) => {
    if (Array.isArray(node)) return node.forEach((n) => walk(n, policy));
    if (!node || typeof node !== 'object') return;
    const entry = node as Record<string, unknown>;
    if (entry.action === 'BLOCKED')
      found.push(
        `${policy}:${[entry.name, entry.type].find((v) => typeof v === 'string') ?? 'unknown'}`,
      );
    for (const [key, value] of Object.entries(entry))
      if (typeof value === 'object') walk(value, policy || key);
  };
  for (const assessment of assessments ?? []) walk(assessment, '');
  return found;
}

/**
 * Sends retrieved web and KB text through the Bedrock guardrail as INPUT before
 * the model reads it. Only a block withholds the text: the guardrail also masks
 * phone numbers, emails and addresses on input, and a hotel's contact details
 * are what the guest asked for. Fails closed when the call errors. Each check
 * is a span with the outcome and the policies that fired, never the text.
 */
export function buildRetrievedTextGuard(
  config: Config,
  options: { client?: BedrockRuntimeClient; tracer?: Tracer } = {},
): RetrievedTextGuard | undefined {
  const id = config.LANGGRAPH_GUARDRAIL_ID;
  const version = config.LANGGRAPH_GUARDRAIL_VERSION;
  if (!id || !version) return undefined;
  const client =
    options.client ??
    new BedrockRuntimeClient({ region: config.LANGGRAPH_BEDROCK_REGION });
  const tracer = options.tracer ?? trace.getTracer(GUARDRAIL_SCOPE);

  return {
    check: (text, source) =>
      tracer.startActiveSpan(
        'guardrail.apply',
        {
          kind: SpanKind.CLIENT,
          attributes: {
            'guardrail.id': id,
            'guardrail.version': version,
            'guardrail.source': source,
            'guardrail.text_length': text.length,
          },
        },
        async (span) => {
          try {
            const result = await client.send(
              new ApplyGuardrailCommand({
                guardrailIdentifier: id,
                guardrailVersion: version,
                source: 'INPUT',
                content: [{ text: { text } }],
              }),
            );
            const blocked = blockedPolicies(result.assessments);
            span.setAttributes({
              'guardrail.action': result.action ?? 'NONE',
              'guardrail.blocked': blocked.length > 0,
              'guardrail.policies': blocked,
            });
            return blocked.length ? WITHHELD : text;
          } catch (err) {
            span.recordException(err as Error);
            span.setStatus({ code: SpanStatusCode.ERROR });
            span.setAttribute('guardrail.blocked', true);
            console.warn(
              `guardrail check failed: ${err instanceof Error ? err.name : 'error'}`,
            );
            return WITHHELD;
          } finally {
            span.end();
          }
        },
      ),
  };
}
