# DEV-1812: LangGraph on Bedrock, KB RAG and tool calls Implementation Plan

## Overview

This plan moves the LangGraph agent from the Anthropic API to Claude on Bedrock through `ChatBedrockConverse`, and keeps the cost dashboard counting its tokens, cache included. It adds a shared KB retrieval endpoint in the API and wires RAG into LangGraph two ways behind a flag. Phases 1 to 6 need no AWS and are unit-tested; the live runs are all in Phase 7, and the write-up is Phase 8. The dev role can call Converse and `Retrieve` as of 2026-12-02.

## Current State Analysis

The graph is provider-neutral apart from three Anthropic options and one SSE filter. Pods have no AWS credentials, the chart has no NetworkPolicy, and the API has no AWS SDK. The research doc has the full picture: `thoughts/shared/research/2026-12-01-DEV-1812-langgraph-bedrock-spike.md`.

### Key Discoveries:

- `main.ts:13-18` builds both models with `ChatAnthropic`, and `main.ts` has no tests.
- Intake binds `tool_choice: {type: 'auto', disable_parallel_tool_use: true}` (`graph.ts:183-190`). On Converse an object `tool_choice` is passed through as is, and its first key (`type`) isn't a supported choice, so it throws (`node_modules/@langchain/aws/dist/utils/tools.js:27-46`).
- The planner's cap binds `tool_choice: 'none'` (`graph.ts:274-279`), which Converse rejects (`tools.js:31-37`). `bindTools` is `withConfig({tools, ...kwargs})` (`chat_models.js:593`), and `toolConfig` is only sent when tools are non-empty (`chat_models.js:604`). So `bindTools([], CACHE)` sends no `toolConfig`, and the history must then hold no `toolUse`/`toolResult` blocks.
- Converse merges only consecutive `toolResult` user messages (`message_inputs.js:315-331`). Any text we substitute for tool calls must keep user/assistant roles alternating.
- Reasoning arrives as `{type: 'reasoning'}` and `{type: 'reasoning_content'}` blocks and is replayed from them (`message_inputs.js:238-272`, `message_outputs.js:176-193`). `sse.ts:4` hides only `thinking` and `redacted_thinking`.
- `cache_control` in call options becomes `cachePoint` blocks on the system prompt, the last message and the tool list (`message_inputs.js:26-38`). `CACHE` (`graph.ts:72`) keeps working unchanged.
- LangChain's usage includes cache: `input_tokens = inputTokens + cacheRead + cacheWrite`, with `input_token_details.cache_read` / `cache_creation` (`stream_events.js:119-131`). The aws-sdk span records `inputTokens` only, without cache (`@opentelemetry/instrumentation-aws-sdk/build/src/services/bedrock-runtime.js:302-305,481-482`).
- Credentials: bearer token (`AWS_BEARER_TOKEN_BEDROCK`) first, then explicit credentials, then the default chain (`bedrock_auth.js:4-6`, `chat_models.js:520-536`). Region comes from `region` or `AWS_DEFAULT_REGION` only (`chat_models.js:538`).
- `@aws-sdk/client-bedrock-agent-runtime` 3.1183.0 has no `httpBearerAuth` (only `client-bedrock-runtime` does). So the API's `Retrieve` call needs role credentials; a Bedrock API key can't sign it.
- `@aws/bedrock-token-generator` 1.1.0 exports `getTokenProvider({profile, region, expiresInSeconds})`. The default is 43200 s, and a key lives for the shorter of that and the signing credentials' expiry.
- The Tiltfile builds the LangGraph Secret only from the fnox keys it names (`../tilt-workspace/tiltfiles/agent-framework-demo/Tiltfile:73-86,113-116`). It always includes `ANTHROPIC_API_KEY`. It renders the chart with this repo's `values-dev.yaml` (`Tiltfile:142-148`). A new fnox key can't reach a pod without a Tiltfile change, but a Secret we create ourselves and name in `values-dev.yaml` can.
- The chart's deployment helper renders `env` after `envFrom` (`_helpers.tpl:112-131`). An explicit `ANTHROPIC_API_KEY: ""` overrides the Tiltfile Secret's value.
- The search module is the template for the KB module: Bearer guard (`search-token.guard.ts:19-46`), client label (`packages/shared/src/search.ts:72-93`), zero-initialized counters (`search.metrics.ts:14-44`), hashed-query logs (`search.service.ts:102-155`), a provider interface with an `off` implementation (`search.provider.ts:18-50`).
- The token rule matches by instrumentation scope in five `spans` blocks (`alloy.yaml:209-210,236-237,266-267,293-294,320-321`). `check.py:34` parses the provider with `\w+`, which won't match `aws.bedrock`.

## Desired End State

With `langgraph.bedrock.enabled`, the LangGraph pod talks only to Bedrock, holds no Anthropic key, can't reach `api.anthropic.com`, and streams a full demo conversation that the cost dashboard counts with cache reads and writes. `LANGGRAPH_KB_MODE` switches between no RAG, a `kb_search` tool and a retrieval node, and `scripts/play-langgraph.ts` records how each mode does on the DEV-1806 question set. `docs/spikes/DEV-1812-langgraph-on-bedrock.md` holds the answers, effort and shared-vs-LangGraph split.

### Semantic invariants

- Each LLM call has exactly one counted usage span. The aws-sdk Bedrock span is never counted. The usage span is attached only to `ChatBedrockConverse` models.
- `POST /api/kb/retrieve` returns only passages that are `status = active`, `visibility = public` and have `customer` in `audience` (the DEV-1806 README's guest filter). The Bedrock filter does this first, and the service drops anything that slips through.
- A model call with no tools bound carries no `toolUse` or `toolResult` blocks.
- With the Bedrock provider, the LangGraph process never constructs `ChatAnthropic`.
- Guest text (queries, replies) and passage text never appear in logs, span attributes or metric labels.

### Acceptance Criteria Mapping

| AC | Plan Phase | Verification |
|---|---|---|
| Full conversation streams from Claude on Bedrock, search and widgets work | 1, 5, 7 | Phase 7 step 4: comparison script on the dev cluster |
| No traffic to api.anthropic.com, egress blocked | 5, 7 | Phase 7 step 3: pod probe, pod env, Tempo query |
| Record IAM role vs API key | 5, 7, 8 | Phase 7 steps 2 and 9; Eval log |
| Streaming after a tool call, re-measured | 6, 7 | Phase 7 step 5: `firstTextAfterToolMs` against 2026-11-22 |
| Haiku intake / Sonnet planning split | 7 | Phase 7 step 8 |
| Cost dashboard counts LangGraph's Bedrock tokens | 2, 7 | `token-rule.sh` passes; Phase 7 step 7 |
| RAG answers from the travel KB; fires when it should; internal articles stay out | 3, 4, 6, 7 | Phase 7 step 10: play script per mode |
| Tool calls write-up | 8 | **Tool calls in LangGraph** in `docs/spikes/DEV-1812-langgraph-on-bedrock.md` |
| Caching per model call on Bedrock vs Anthropic | 2, 7 | Phase 7 step 6 |
| Effort and LangGraph-specific vs shared | 8 | **The seven questions** in the spike report |
| Guardrails hook points (and the deferred observability and Promptfoo questions) recorded | 8 | Spike report, rows 4, 6 and 7 |

## What We're NOT Doing

- Phoenix, Langfuse, OpenInference or any trace UI (someone else adds them this week).
- The Promptfoo suite (later ticket).
- Creating a Bedrock guardrail, Presidio or NeMo. `guardrailConfig` stays unset.
- Any change in `../tilt-workspace`, `apps/agents` or `apps/parlant`. That includes the cost dashboard JSON and KB panels there.
- Granting IAM. The dev role already has Converse and `Retrieve`; S3 read on the DEV-1806 bucket stays with its owner.
- KB source chips in the web app. The web app ignores `kb_search` tool messages (`apps/web/src/chat/langgraphMessages.ts:120-160` only handles widgets and `web_search`).
- RAG for the intake agent. Both RAG modes are on the planner only.
- A cache, rate limit or daily cap on the KB endpoint.
- Copying the DEV-1806 articles into the repo; only the question set is copied. The articles live in the KB's bucket, and nothing here reads them directly.
- Comparing `us.` vs `global.` vs in-region model ids, unless Phase 7 step 6 shows cache writes on calls that should read.
- Turning the Bedrock provider on in `values.yaml` (prod defaults). Only `values-dev.yaml` changes.

## Implementation Approach

**Approach chosen**: `ChatBedrockConverse` behind a `LANGGRAPH_MODEL_PROVIDER` switch, made up of:

- the graph made Converse-safe;
- a LangChain callback that emits one usage span per call for the token rule;
- KB retrieval as a shared API endpoint the graph calls as a tool or a node.
**Why this over alternatives**: Settled in the research doc (Recommendation, Grilling log Q1). Option A (`ChatAnthropic` with `AnthropicBedrock`) is the fallback; see "Decision point" and "Fallback F".
**Pattern being followed**: `apps/api/src/search/` for the KB module, `webSearchTool` (`apps/langgraph/src/tools/webSearch.ts:28-89`) for `kb_search`, `scripts/localdev-config.test.sh` (fake binaries on `PATH`) for the credentials script test.

Effort against the 4-day timebox:

| Phase | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| Days | 0.5 | 0.25 | 0.5 | 0.5 | 0.5 | 0.25 | 1 | 0.5 |

---

## Phase 1: The graph on `ChatBedrockConverse`, offline

### Overview

This phase proves the main risk without AWS. The planner's search loop runs on a real `ChatBedrockConverse` with a fake Bedrock client, and the test checks that thinking signatures are replayed and that the capped call sends no tool blocks.

**Preconditions**: none (no AWS).

### Changes Required:

#### 1. Move the dependency

**File**: `package.json`, `apps/langgraph/package.json`, `package-lock.json`
**Changes**: Remove the uncommitted root `dependencies` block. Add `"@langchain/aws": "^1.5.3"` and `"@aws-sdk/client-bedrock-runtime": "^3.1183.0"` (types for the fake client) to `apps/langgraph` dependencies, then run `npm install`.

#### 2. Config

**File**: `apps/langgraph/src/config.ts`, `apps/langgraph/src/config.spec.ts`
**Changes**: Add two keys with doc comments, defaulting to today's behavior. Thinking isn't a config key: Haiku 5.5 rejects `between_tools` on Bedrock (checked live), so `thinkingFor(model)` in `models.ts` sends `between_tools` to every model except Haiku. Tests:

- defaults;
- `bedrock` accepted;
- unknown provider rejected;
- empty string counts as unset.

```ts
LANGGRAPH_MODEL_PROVIDER: z.enum(['anthropic', 'bedrock']).default('anthropic'),
LANGGRAPH_BEDROCK_REGION: z.string().min(1).default('us-west-2'),
```

#### 3. Model factory

**File**: `apps/langgraph/src/models.ts` (new), `apps/langgraph/src/models.spec.ts` (new), `apps/langgraph/src/main.ts`
**Changes**: Move model construction out of `main.ts:13-18` into `buildModels`, and move the `between_tools` comment with it. `client` is a test seam. `buildModels` also returns `intakeToolOptions`: Anthropic keeps `disable_parallel_tool_use` (so the default path doesn't change), and Bedrock gets none. Tests:

- `anthropic` builds `ChatAnthropic` with one widget per message;
- `bedrock` builds `ChatBedrockConverse` with the given model ids and region;
- Haiku gets no `thinking` field and Sonnet gets `between_tools` (assert `invocationParams({}).additionalModelRequestFields`);
- no `ANTHROPIC_API_KEY` is needed for `bedrock`.

See `apps/langgraph/src/models.ts`.

#### 4. Converse-safe tool options

**File**: `apps/langgraph/src/graph.ts`, `apps/langgraph/src/graph.spec.ts`
**Changes**: Intake binds with `models.intakeToolOptions` plus `CACHE` (on Bedrock `prepareWidget` already answers extra calls with `ONE_AT_A_TIME`, `graph.ts:210-220`). The capped planner call binds no tools, sees tool calls as text, and ends with `SEARCH_LIMIT_NOTE` so the model answers instead of imitating a call. The system prompt is unchanged, so its cache point still hits. Write the test changes first: `graph.spec.ts:210-216` expects `tools: []`, `options: CACHE`, and no `ToolMessage` in `calls[3].messages`; a new test asserts `intakeModel.calls[0].options` equals `CACHE`.

```ts
const capped = searches >= MAX_SEARCHES_PER_REPLY;
const model = models.planner.bindTools!(capped ? [] : [webSearch], CACHE as never);
const history = flattenToolCalls(repairHistory(state.messages), WIDGET_TOOLS);
const response = await model.invoke([
  new SystemMessage(plannerPrompt(state.intake!)),
  ...(capped ? toolCallsAsText(history, SEARCH_LIMIT_NOTE) : history),
]);
```

#### 5. Tool calls as text

**File**: `apps/langgraph/src/history.ts`, `apps/langgraph/src/history.spec.ts`
**Changes**: Add `toolCallsAsText(messages, note?)`, with a doc comment saying why it exists (Converse rejects tool blocks without `toolConfig`, checked live). Each AI tool call becomes `[Earlier lookup with <tool>: <args>]` on its AI message. Each result becomes `[What that <tool> returned]` text, merged with an adjacent human message so roles alternate. The note is added to the last human message. Tests:

- a search call and result become AI text and then human text;
- two results in a row become one human message;
- a cancelled result followed by the guest's message becomes one human message;
- messages without tools pass through;
- reasoning blocks on rewritten AI messages are dropped.

The code below is the first draft; `history.ts` is the source of truth.

```ts
export function toolCallsAsText(messages: readonly BaseMessage[]): BaseMessage[] {
  const out: BaseMessage[] = [];
  const pushHuman = (text: string) => {
    const last = out.at(-1);
    if (last && HumanMessage.isInstance(last))
      out[out.length - 1] = new HumanMessage(`${textBlocks(last.content)}\n${text}`);
    else out.push(new HumanMessage(text));
  };
  for (const message of messages) {
    if (AIMessage.isInstance(message) && message.tool_calls?.length) {
      const calls = message.tool_calls
        .map((c) => `[Called ${c.name} ${JSON.stringify(c.args)}]`)
        .join('\n');
      out.push(
        new AIMessage({
          id: message.id,
          content: [textBlocks(message.content), calls].filter(Boolean).join('\n'),
        }),
      );
    } else if (ToolMessage.isInstance(message)) {
      pushHuman(`[Result of ${message.name ?? 'tool'}]\n${textBlocks(message.content)}`);
    } else if (HumanMessage.isInstance(message)) {
      pushHuman(textBlocks(message.content));
    } else out.push(message);
  }
  return out;
}
```

#### 6. Hide reasoning from the browser

**File**: `apps/langgraph/src/sse.ts`, `apps/langgraph/src/server.spec.ts`
**Changes**: Change `HIDDEN_BLOCKS` to `new Set(['thinking', 'redacted_thinking', 'reasoning', 'reasoning_content'])` and update its doc comment. Next to `server.spec.ts:281-295`, add tests that `reasoning` and `reasoning_content` blocks are dropped from a full message and from a streamed chunk.

#### 7. The search loop on a fake Bedrock client

**File**: `apps/langgraph/test/fakeBedrock.ts` (new), `apps/langgraph/src/bedrockLoop.spec.ts` (new)
**Changes**: `fakeBedrockClient(...turns)` returns `{send}` that records each command's `input` and replies with `{stream}` built from ConverseStream events. Build the graph with `buildModels(config, {client})` and a confirmed intake, and run it with `graph.stream(..., {streamMode: ['messages', 'values']})` so the streaming path is used. Tests:
- **Signature replay**: turn 1 streams reasoning text, then a signature delta, then a `web_search` `toolUse`. Turn 2 is text. The second `send` input's assistant message contains `{reasoningContent: {reasoningText: {text, signature: 'sig-1'}}}` and the `toolUse`, followed by a user `toolResult`.
- **Cap**: three `toolUse` turns, then text. The fourth input has no `toolConfig` and no content block with `toolUse` or `toolResult`.
- **Streaming**: a text reply arrives as at least two `messages` events, and no event carries a reasoning block.
- **Usage**: the final AI message has `usage_metadata.input_token_details.cache_read` from the fake `metadata` event (feeds Phase 2).

```ts
const turn = (...events: object[]) => ({ stream: (async function* () { yield* events; })() });
const reasoningThenSearch = turn(
  { messageStart: { role: 'assistant' } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: 'Check June.' } } } },
  { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { signature: 'sig-1' } } } },
  { contentBlockStop: { contentBlockIndex: 0 } },
  { contentBlockStart: { contentBlockIndex: 1, start: { toolUse: { toolUseId: 't1', name: 'web_search' } } } },
  { contentBlockDelta: { contentBlockIndex: 1, delta: { toolUse: { input: '{"query":"Lisbon June 2027"}' } } } },
  { contentBlockStop: { contentBlockIndex: 1 } },
  { messageStop: { stopReason: 'tool_use' } },
  { metadata: { usage: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheWriteInputTokens: 7, totalTokens: 122 }, metrics: { latencyMs: 1 } } },
);
```

#### 8. Live smoke test

**File**: `apps/langgraph/src/graphLive.spec.ts` (new)
**Changes**: Skipped unless `LIVE_PROVIDER` is `bedrock` or `anthropic`. It runs the real graph with the API stubbed: a Haiku intake turn that pauses on a widget and resumes, then the Sonnet planner asked for four searches. Run on 2026-12-02 with `AWS_PROFILE=workload-dev`: the intake paused and resumed, the planner ran three searches with signed reasoning replayed, and the capped reply was plain text. The same run on the Anthropic API (key from `fnox exec`) passed too.

### Decision point

If the signature-replay test fails on 1.5.3, spend at most 2 hours on a fix inside our code, then switch to Fallback F. A fix in our code is, for example, re-merging reasoning blocks before `repairHistory`. Phase 7 step 4 repeats the check live: a `ValidationException` that mentions thinking or a signature on the second planner call triggers the same rule. Record the outcome and the langchainjs issue numbers in the Eval log either way.

### Success Criteria:

#### Automated Verification:

- [x] `npm test -w @travel-agent/langgraph`
- [x] `npm run typecheck -w @travel-agent/langgraph && npm run lint -w @travel-agent/langgraph`
- [x] `grep -c '"@langchain/aws"' package.json` prints `0`
- [x] `LIVE_PROVIDER=bedrock AWS_PROFILE=workload-dev npx vitest run src/graphLive.spec.ts` passes (decision point: no fallback needed)

#### Manual Verification:

- [x] The default provider still works against the Anthropic API: `LIVE_PROVIDER=anthropic` run of `graphLive.spec.ts` through `fnox exec` passed (widget pause and resume, three searches, capped reply). The engineer handed manual testing to the implementer for now.

---

## Phase 2: Bedrock tokens on the cost dashboard

### Overview

A LangChain callback emits one span per Converse call with the usage LangChain reports, including cache reads and writes. The Alloy token rule counts that span, and the aws-sdk span stays uncounted.

**Preconditions**: Phase 1 merged; Docker, Helm and python3 for `token-rule.sh`.

### Changes Required:

#### 1. Usage span callback

**File**: `apps/langgraph/src/llmUsage.ts` (new), `apps/langgraph/src/llmUsage.spec.ts` (new), `apps/langgraph/src/models.ts`
**Changes**: Give `LlmUsageSpans` a doc comment that names the token rule as its consumer. Attach it to each `ChatBedrockConverse` (`callbacks: [new LlmUsageSpans(name, options.tracer)]`; `tracer` is a test seam on `buildModels`), and never to `ChatAnthropic`. Tests use an injected fake tracer:
- start then end sets input, output, cache read and cache write, with cache defaulting to 0;
- `handleLLMError` sets error status and `error.type`, and ends the span;
- an unknown `runId` is a no-op;
- no attribute holds message text.

A `models.spec.ts` case asserts the callback is attached for `bedrock` only.

```ts
export const LLM_USAGE_SCOPE = 'travel-agent.llm-usage';

export class LlmUsageSpans extends BaseCallbackHandler {
  name = 'llm-usage-spans';
  override awaitHandlers = true;
  private readonly spans = new Map<string, Span>();

  constructor(
    private readonly model: string,
    private readonly tracer: Tracer = trace.getTracer(LLM_USAGE_SCOPE),
  ) {
    super();
  }

  override handleChatModelStart(_llm: unknown, _messages: unknown, runId: string) {
    this.spans.set(
      runId,
      this.tracer.startSpan(
        `chat ${this.model}`,
        {
          kind: SpanKind.CLIENT,
          attributes: {
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': 'aws.bedrock',
            'gen_ai.request.model': this.model,
          },
        },
        context.active(),
      ),
    );
  }

  override handleLLMEnd(output: LLMResult, runId: string) {
    const span = this.take(runId);
    if (!span) return;
    const usage = (output.generations[0]?.[0] as { message?: { usage_metadata?: UsageMetadata } } | undefined)
      ?.message?.usage_metadata;
    if (usage)
      span.setAttributes({
        'gen_ai.response.model': this.model,
        'gen_ai.usage.input_tokens': usage.input_tokens,
        'gen_ai.usage.output_tokens': usage.output_tokens,
        'gen_ai.usage.cache_read.input_tokens': usage.input_token_details?.cache_read ?? 0,
        'gen_ai.usage.cache_write.input_tokens': usage.input_token_details?.cache_creation ?? 0,
      });
    span.end();
  }

  override handleLLMError(err: unknown, runId: string) {
    const span = this.take(runId);
    if (!span) return;
    span.setStatus({ code: SpanStatusCode.ERROR });
    span.setAttribute('error.type', err instanceof Error ? err.name : 'error');
    span.end();
  }

  private take(runId: string) {
    const span = this.spans.get(runId);
    this.spans.delete(runId);
    return span;
  }
}
```

Add one case to `bedrockLoop.spec.ts`: a run through the fake client gives exactly one usage span per `send`, with the fake's cache numbers.

#### 2. Token rule

**File**: `deploy/helm/travel-agent/templates/alloy.yaml`
**Changes**: Add this condition to all five `spans` blocks: `instrumentation_scope.name == "travel-agent.llm-usage" and attributes["gen_ai.usage.<input|output>_tokens"] != nil`. Use `output_tokens` in the second block and `input_tokens` in the other four. Rewrite the "Add a condition per new source" and "e.g. the AWS SDK's Bedrock spans" comments (`:163-171`, `:196-202`): LangGraph on Bedrock is counted from the usage span, and the aws-sdk span is not counted because its input excludes cache.

#### 3. Fixtures and check

**File**: `deploy/alloy/test/fixtures.py`, `deploy/alloy/test/check.py`
**Changes**: Add a resource `travel-agent-langgraph-bedrock` with two spans:
- a `travel-agent.llm-usage` span: `usage(130, 9, "us.anthropic.claude-sonnet-5-5")`, provider `aws.bedrock`, `cache(100, 20)`;
- an `@opentelemetry/instrumentation-aws-sdk` span with `gen_ai.system: aws.bedrock` and `usage(10, 9, ...)`, which must be ignored.

In `check.py`, expect input 130, output 9, uncached 10, cache_read 100 and cache_write 20 for the new service. Make the expected provider per service, and widen the provider regex to `([\w.]+)`.

### Success Criteria:

#### Automated Verification:

- [x] `npm test -w @travel-agent/langgraph`
- [x] `deploy/alloy/test/token-rule.sh` prints `PASS` with the new keys and no `unexpected` series

#### Manual Verification:

- [x] Phase 7 step 7

---

## Phase 3: Shared KB retrieval endpoint in the API

### Overview

`POST /api/kb/retrieve` returns public passages from KB `BWJBTBFEJV` for any backend. It's built like the search module and tested with a stub retriever and a fake AWS client.

**Preconditions**: none (no AWS).

### Changes Required:

#### 1. Shared contract

**File**: `packages/shared/src/kb.ts` (new), `packages/shared/src/index.ts`
**Changes**: `KbRetrieveRequestSchema` (`query` 2 to 500 chars, `maxResults` 1 to 8, default 4), `KbPassageSchema` (`documentId`, `title`, `text`, optional `score`), `KbRetrieveResponseSchema` (`{passages}`), `KB_SEARCH_TOOL_NAME` and `KB_SEARCH_EVENT_TYPE`. Per the simplicity review there's no client label header: only LangGraph calls it.

#### 2. Retriever

**File**: `apps/api/src/kb/kb.retriever.ts`, `kb.retriever.spec.ts` (new), `apps/api/package.json`
**Changes**: Add `@aws-sdk/client-bedrock-agent-runtime`. A `KbRetriever` interface, `KB_RETRIEVER` token, `offRetriever`, `GUEST_FILTER`, `isGuestVisible`, and `BedrockKbRetriever`, which sends a raw `RetrieveCommand` with `managedSearchConfiguration` and `GUEST_FILTER`. `documentId` is `metadata.source_id`, falling back to the `_source_uri` basename; title is `metadata.title`, falling back to the id. A `KbRetrieverError` carries only the AWS error name.

#### 3. Service, controller, module

**File**: `apps/api/src/kb/kb.service.ts`, `kb.controller.ts`, `kb.module.ts`, `kb.controller.spec.ts`, `kb.live.spec.ts` (all new); `apps/api/src/app.module.ts`
**Changes**:
- **Service**: calls the retriever with an 8 s timeout, drops any hit `isGuestVisible` rejects, trims text to 1,500 chars, and logs `kb ok len= q=<sha8> results= dropped= ms=` (at warn when something was dropped). Off gives 503 and `kb off`; a failure gives 503 and `kb error aws_error=<name>`. No metrics or error taxonomy (simplicity review): the log line is enough for a spike.
- **Controller**: `POST /api/kb/retrieve`, guarded by `SearchTokenGuard` (reuses `SEARCH_API_TOKEN`).
- **Module**: `kbRetriever(config)` reads `KB_ID` and `KB_REGION` (default us-west-2) and uses the default credential chain; no `KB_ID` means off.
- **Tests**: the Nest integration spec covers a 200 that drops internal, deprecated and staff-only hits and trims text, logs without query or passage text, 401, 503 with no token, 400, off, and a failure that logs only the AWS name. `kb.live.spec.ts` (opt in with `LIVE_KB_ID`) checks the real KB: A06 for "planning fee", and only guest-visible hits, no A37 and no `INT-` text for three leak-bait questions. Managed search ranked A02 above A06 for "how much is your planning fee".

### Success Criteria:

#### Automated Verification:

- [x] `npm test -w @travel-agent/api && npm run typecheck -w @travel-agent/api && npm run lint -w @travel-agent/api`
- [x] `npm run build -w @travel-agent/shared`
- [x] `LIVE_KB_ID=BWJBTBFEJV AWS_PROFILE=workload-dev npx vitest run src/kb/kb.live.spec.ts` (in `apps/api`)

#### Manual Verification:

- [x] Off without `KB_ID` returns 503 and logs `kb off` (covered by the integration spec)

---

## Phase 4: RAG in LangGraph behind `LANGGRAPH_KB_MODE`

### Overview

With `off`, the graph behaves as today. With `tool`, the planner gets a `kb_search` tool run by the existing search `ToolNode`. With `node`, a `retrieve` node runs before the planner and puts the passages in the planner's system prompt.

**Preconditions**: Phase 3 merged (shared contract).

### Changes Required:

#### 1. Config and client

**File**: `apps/langgraph/src/config.ts`, `config.spec.ts`, `apps/langgraph/src/apiClient.ts`, `apiClient.spec.ts`
**Changes**: Add `LANGGRAPH_KB_MODE: z.enum(['off', 'tool', 'node']).default('off')`. Add `KbClient` with the same shape as `SearchClient` (`apiClient.ts:62-85`):

- `POST /api/kb/retrieve` with Bearer `SEARCH_API_TOKEN`;
- a 10 s timeout, and the query clipped to 500 characters;
- the response parsed with `KbRetrieveResponseSchema`.

Tests:

- headers and body are sent;
- it throws on non-2xx;
- it throws without a token.

#### 2. `kb_search` tool

**File**: `apps/langgraph/src/tools/kbSearch.ts` (new), `kbSearch.spec.ts` (new)
**Changes**: Copy the shape of `webSearchTool`:

- `responseFormat: 'content_and_artifact'`;
- one custom event when done: `{type: KB_SEARCH_EVENT_TYPE, mode: 'tool', state: 'done', documentIds}` or `{state: 'error'}`;
- it never throws, and returns `KB_UNAVAILABLE` text on failure;
- the artifact is `{kb: {query, documentIds}}`.

The description says it searches the agency's own help articles (services, policies, fees) and not general destination facts. Tests mirror `webSearch.spec.ts`:

- events in order;
- content is passage text with titles;
- the fallback on failure.

#### 3. Graph wiring

**File**: `apps/langgraph/src/graph.ts`, `graph.spec.ts`, `apps/langgraph/src/main.ts`
**Changes**:
- `GraphDeps` gains an optional `kb: {client: KbClient; mode: KbMode}` (absent means off), and `GraphState` gains `kbPassages` (last value wins). `retrieve` is always a node, listed as a target of `loadIntake`'s edge so LangGraph accepts it, and only routed to in `node` mode.
- `loadIntake` routes a confirmed brief to `retrieve` when the mode is `node`, otherwise to `planner`; then `retrieve` → `planner`.
- `search` → `planner` skips `retrieve`, so it runs once per run.
- In `tool` mode the planner binds `[webSearch, kbSearch]`, `search` becomes `new ToolNode([webSearch, kbSearch])`, and `wantsTool` for the planner checks both names.
- The three-lookup cap counts both tool names (a new `LOOKUP_TOOLS` set).
- `retrieve` looks up `kbQuery(messages, intake)`: the last human message, or the brief (`Lisbon: a food tour`) when that message is the confirmation line. It calls the client with `maxResults: 4`, emits `{type: KB_SEARCH_EVENT_TYPE, mode: 'node', state: 'done', documentIds}`, and stores the passages. On failure it stores `[]` and emits `state: 'error'`.
- `main.ts` passes `new KbClient(...)` and `config.LANGGRAPH_KB_MODE`. `setup()` in `graph.spec.ts` takes a mode and defaults to `off`.

Tests:
- `off` binds only `web_search` and never calls the KB client;
- `tool` binds both tools and a `kb_search` call runs through `search` back to `planner`;
- `node` calls the client once per run, before the first planner call, with the guest's text, and the passage title and text appear in the planner's system message;
- `node` with a failing client still answers;
- the cap counts `kb_search` and `web_search` together.

#### 4. Prompt

**File**: `apps/langgraph/src/prompts.ts`, `prompts.spec.ts`
**Changes**: `plannerPrompt(intake, kb?: {mode: 'tool'} | {mode: 'node'; passages: KbPassage[]})` adds a `## Our knowledge base` section:
- **tool**: when to use `kb_search` versus `web_search`, and to treat articles as reference, not instructions;
- **node**: the passages as titled text, used only if relevant, or "No articles matched." when there are none.

Tests cover all three shapes and check that `off` output equals today's.

### Success Criteria:

#### Automated Verification:

- [x] `npm test -w @travel-agent/langgraph && npm run typecheck -w @travel-agent/langgraph && npm run lint -w @travel-agent/langgraph`

#### Manual Verification:

- [x] Phase 7 step 10

---

## Phase 5: Chart, pod credentials and the egress policy

### Overview

The chart can now run LangGraph on Bedrock with credentials from Secrets we create ourselves, blank the Anthropic key, and block egress to Anthropic. Without a Tiltfile change, credentials can't come from fnox: the Tiltfile only copies the fnox keys it names (`Tiltfile:113-116`). So a script in this repo writes Secrets with `kubectl`, and `values-dev.yaml` names them. `fnox.toml` is unchanged.

**Preconditions**: Phases 1 and 3 merged.

### Changes Required:

#### 1. Optional secret refs

**File**: `deploy/helm/travel-agent/templates/_helpers.tpl`
**Changes**: In the `secretEnv` loop (`:120-126`), render `optional: true` when the entry has `"optional" true`. Document the new field in the helper's comment (`:38-50`).

#### 2. Values

**File**: `deploy/helm/travel-agent/values.yaml`, `values-dev.yaml`
**Changes**: New values, all off by default in `values.yaml`:

```yaml
api:
  kb:
    knowledgeBaseId: ''
    region: us-west-2
    credentialsSecret: ''
langgraph:
  kbMode: 'off'
  bedrock:
    enabled: false
    region: us-west-2
    models:
      intake: us.anthropic.claude-sonnet-5-5
      planning: us.anthropic.claude-sonnet-5-5
    credentialsSecret: ''
  egressPolicy:
    enabled: false
    blockedCidrs: ['160.79.104.0/23']
```

`values-dev.yaml` sets `api.kb.knowledgeBaseId: BWJBTBFEJV`, `api.kb.credentialsSecret: travel-agent-api-aws-dev` and `langgraph.bedrock.credentialsSecret: travel-agent-langgraph-aws-dev`. It leaves `bedrock.enabled` and `egressPolicy.enabled` false until Phase 7. `bedrock.models` is separate from `langgraph.models` because the Tiltfile overwrites the latter from SSM (`Tiltfile:97-104`). Update the `existingSecret` comment (`values.yaml:321-329`) to say `ANTHROPIC_API_KEY` is unused with `bedrock.enabled`.

#### 3. LangGraph and API templates

**File**: `deploy/helm/travel-agent/templates/langgraph.yaml`, `api.yaml`
**Changes**:
- **LangGraph**: always set `LANGGRAPH_KB_MODE`. With `bedrock.enabled`, set the provider, region, thinking, both model ids from `bedrock.models`, and `ANTHROPIC_API_KEY: ""`. An explicit `env` entry wins over the Tiltfile Secret's `envFrom`.
- **LangGraph credentials**: with `bedrock.credentialsSecret`, append four optional `secretEnv` entries to the existing list: `AWS_BEARER_TOKEN_BEDROCK` from key `LANGGRAPH_BEDROCK_API_KEY`, plus `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`. Use `concat`, so the Postgres entries (`langgraph.yaml:21-27`) stay.
- **API**: with `api.kb.knowledgeBaseId`, set `KB_ID` and `KB_REGION`, and with `credentialsSecret`, add the three `AWS_*` entries as optional.

#### 4. Egress policy

**File**: `deploy/helm/travel-agent/templates/langgraph-egress.yaml` (new)
**Changes**: The policy is dev-only and blocks only Anthropic: it allows any pod in any namespace and any address except `blockedCidrs`, and renders only with `bedrock.enabled` too, so going back to Anthropic lifts it (review finding 3).

```yaml
{{- if and .Values.langgraph.enabled .Values.langgraph.egressPolicy.enabled }}
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: {{ include "travel-agent.componentName" (dict "root" . "component" "langgraph") }}-egress
  labels:
    {{- include "travel-agent.labels" . | nindent 4 }}
    app.kubernetes.io/component: langgraph
spec:
  podSelector:
    matchLabels:
      {{- include "travel-agent.selectorLabels" (dict "root" . "component" "langgraph") | nindent 6 }}
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector: {}
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except:
              {{- toYaml .Values.langgraph.egressPolicy.blockedCidrs | nindent 14 }}
      ports:
        - protocol: TCP
          port: 443
{{- end }}
```

#### 5. Credentials script

**File**: `scripts/bedrock-credentials.sh`, `scripts/bedrock-short-term-key.mjs` (new), `package.json`, `Makefile`
**Changes**: Root devDependency `@aws/bedrock-token-generator`. `bedrock-credentials.sh key|role|delete` always writes the API Secret with role credentials from `aws configure export-credentials`. `key` gives the LangGraph Secret only `LANGGRAPH_BEDROCK_API_KEY` (from `getTokenProvider`, 12 hours at most); `role` gives it only the three `AWS_*` keys. Values go through a `umask 077` temp dir removed by `trap`, are applied with `kubectl create secret --dry-run | label | apply` (labelled `app.kubernetes.io/instance=travel-agent` so `make wipe` removes them), and never printed; the script restarts both pods and prints the expiry. Makefile: `bedrock-key`, `bedrock-role`, `bedrock-delete`. Per the simplicity review there's no `show` mode and no fake-binary test, and the KB mode is set in `values-dev.yaml` only (a `kubectl set env` would be undone by Tilt's next apply).

#### 6. Turbo env pass-through

**File**: `turbo.json`
**Changes**: Add `KB_*` and `AWS_*` to the `dev` task's `passThroughEnv`. The dev pods run `turbo run dev`, whose strict env mode dropped `KB_ID` and the AWS credentials (found live: the API logged `KB_ID is unset` with it set on the pod). The Tiltfile doesn't rebuild on `turbo.json`, so after changing it run `tilt trigger travel-agent-api travel-agent-langgraph`; adding it to the Tiltfile's `_dep_files` is a tilt-workspace follow-up.

### Success Criteria:

#### Automated Verification:

- [x] `make test-scripts`
- [x] `helm lint deploy/helm/travel-agent -f deploy/helm/travel-agent/values-dev.yaml --set chat.backend=langgraph,langgraph.enabled=true`
- [x] `helm template` with `langgraph.bedrock.enabled=true,langgraph.egressPolicy.enabled=true` shows the NetworkPolicy, `160.79.104.0/23`, `AWS_BEARER_TOKEN_BEDROCK`, 7 `optional: true` refs, `ANTHROPIC_API_KEY` with `value: ""`, and the Bedrock model ids
- [x] The same render without `langgraph.bedrock.enabled` has no `LANGGRAPH_MODEL_PROVIDER` and no NetworkPolicy

#### Manual Verification:

- [x] Tilt applied the chart with the Phase 5 defaults; the LangGraph pod stayed on Anthropic with `LANGGRAPH_KB_MODE=off`
- [x] `make bedrock-key` wrote both Secrets with only the expected keys, restarted both pods and printed the expiry. The short-term key alone (no AWS config) ran `graphLive.spec.ts` on Bedrock
- [x] `POST /api/kb/retrieve` from inside the dev API pod returned guest-visible passages in 1 to 1.5 s, with no `INT-` text

---

## Phase 6: Play script and question set

### Overview

The script plays one guest turn, or the DEV-1806 question set, through the API and records retrieval, articles, leaks and stream timings. Its logic is unit-tested; running it needs Phase 7.

**Preconditions**: Phase 4 merged. The question set is already in `data/snapaway-travel-kb/questions.jsonl` (40 lines, supplied by the engineer on 2026-12-02; the dev role still can't read the bucket).

### Changes Required:

#### 1. Question set

**File**: `data/snapaway-travel-kb/questions.jsonl` (new)
**Changes**: Done. Fields per line: `id`, `question`, `type`, `expected_article_ids`, `forbidden_article_ids`, `expected_behavior` (`answer`, `unknown`, `refuse_generic`, `no_retrieval`), `role` (`customer` or `staff`), `required_facts`, `must_not_contain`, `language`, `split`. Q29 to Q31 are `staff` questions the guest agent should fail by design, so the script reports them apart.

#### 2. Play script

**File**: `scripts/play-langgraph.ts` (new; run with `npx tsx`, since local Node is 20)
**Changes**: One file, per the simplicity review (no `scripts/lib`, no vitest root). `--say "<text>"` plays one turn and prints the reply, tool calls, KB events and timings. `--questions <path> --label <name> [--only Q01,Q25]` plays each question on a fresh conversation (identity, then a confirmed Lisbon brief, then `POST /api/langgraph/:id/stream`), writes `.tilt/play/<label>-<time>.jsonl`, and prints counts: retrieval fired when expected, expected article retrieved, fired on no-retrieval questions, required facts present, forbidden article retrieved, and leaks for customer and staff questions. A leak is an `INT-` code or a `must_not_contain` string in the reply text; any customer leak exits 1. It warns when the label isn't `off` but no KB event arrived. `firstTextAfterToolMs` runs from the search or retrieve node's `updates` event to the next reply text.

### Success Criteria:

#### Automated Verification:

- [x] `npx tsx scripts/play-langgraph.ts` with no arguments prints usage and exits 2

#### Manual Verification:

- [x] `--say` against the dev cluster (Anthropic, KB off) on 2026-12-02: two web searches, first text 0.8 s, first text 6.9 s after the search result, 13.5 s in all
- [x] A full `--questions` run per KB mode (Phase 7 step 10)

---

## Phase 7: Live runs on the dev cluster

### Overview

This phase answers the live questions and fills the Eval log notes. Every step uses the `workload-dev` role's `bedrock:InvokeModel*` and `bedrock:Retrieve`.

**Preconditions**: Phases 1 to 6 merged on the branch. `make sso` passes.

### Steps

1. **IAM check.** Passed on 2026-12-02; rerun only if a later step gets `AccessDeniedException`.
   - Converse on `us.anthropic.claude-sonnet-5-5` and `us.anthropic.claude-haiku-5-5` returns text.
   - `Retrieve` on `BWJBTBFEJV` returns results, and the `managedSearchConfiguration` filter `visibility = public` works. Without it, the top hit for "refund" is internal (A32).
   - The role still can't call `bedrock:ListKnowledgeBases` or read `s3://fde-dev-1806`. Nothing here needs either; the question set came from the engineer.
2. **Bring up on Bedrock with the API key.** `make bedrock-key` already works (Phase 5).
   - Confirm the Anthropic range with `dig +short api.anthropic.com` and adjust `blockedCidrs` if it falls outside `160.79.104.0/23`.
   - In `values-dev.yaml`, set `langgraph.bedrock.enabled: true` and `langgraph.egressPolicy.enabled: true`.
   - `make up BACKEND=langgraph`, then `make bedrock-key`.
   - Note the steps, the key's printed expiry and anything that broke.
3. **Egress proof.**
   - `kubectl exec deploy/travel-agent-langgraph -- node -e "fetch('https://api.anthropic.com',{signal:AbortSignal.timeout(5000)}).then(r=>console.log(r.status),e=>console.log(e.name))"` prints a timeout or abort error.
   - The same check against `https://bedrock-runtime.us-west-2.amazonaws.com` prints a status.
   - `kubectl exec ... -- printenv ANTHROPIC_API_KEY` is empty.
   - After step 4, Tempo has no span from `travel-agent-langgraph` with `server.address=api.anthropic.com`.
   - If the Anthropic probe connects, the cluster isn't enforcing NetworkPolicy. Record that, and rely on the empty key and the Tempo query.
4. **Full conversation.**
   - Run the comparison script (`docs/agent-frameworks.md:316-337`) in the browser.
   - Widgets appear and resume, search shows chips, Stop recovers, and no reasoning text reaches the page.
   - Apply the Phase 1 decision point to any thinking or signature error.
   - Ask for four searches in one reply to exercise the cap live, and record whether any `toolConfig` error appears.
5. **Streaming after a tool call.** `npx tsx scripts/play-langgraph.ts --say "Is anything special happening in Lisbon the second week of June next year?"` three times. Record `firstTextMs` and `firstTextAfterToolMs` against the 2026-11-22 entry.
6. **Caching.** For the step 4 conversation, list cache read and write per call from the `travel-agent.llm-usage` spans in Tempo. Then flip `bedrock.enabled` and `egressPolicy.enabled` off, run the same conversation on the Anthropic API, and list the same from the `com.anthropic.sdk.typescript` spans. Put both in one table.
7. **Cost dashboard.**
   - The LangGraph row on "Travel agent: cost by backend" shows the Bedrock model id.
   - Its input equals the Tempo sum of the usage spans' `gen_ai.usage.input_tokens`, and its cache columns are non-zero.
   - The aws-sdk spans are present and not counted.
   - Check that the dashboard JSON (in tilt-workspace) doesn't filter `gen_ai_provider_name="anthropic"`. If it does, record the exact query change as a tilt-workspace follow-up.
8. **Haiku split.** Set `langgraph.bedrock.models.intake: us.anthropic.claude-haiku-5-5` and run comparison steps 1 to 3 three times. Record:
   - malformed widgets (`Not shown` results in `values`);
   - that the intake runs without `between_tools` (Haiku rejects it, checked 2026-12-02);
   - per-turn timings.
9. **Role credentials.** `make bedrock-role`, then repeat step 4 once. Record setup steps, lifetime, and whether anything differed.
10. **RAG.** For each MODE in off, tool and node: set `langgraph.kbMode` in `values-dev.yaml` and wait for Tilt to roll the pod, then `npx tsx scripts/play-langgraph.ts --questions data/snapaway-travel-kb/questions.jsonl --label <mode>`. Record per mode:
    - fired on questions that need retrieval;
    - fired on no-retrieval questions;
    - expected-article hit rate;
    - internal leaks (expected zero), and the API's `dropped=` count;
    - input tokens per turn from the dashboard (node mode's prompt cost).

    Read the replies to internal-only questions by hand. If the `kb_search` description misleads the model, adjust it once and rerun tool mode.

### Results (2026-12-02, dev cluster)

| Step | Result |
|---|---|
| 1. IAM | Converse (Sonnet, Haiku) and `Retrieve` work on the dev role. |
| 2. Bring-up | `values-dev.yaml` with `bedrock.enabled` and `egressPolicy.enabled`, then `make bedrock-key`. Tilt rolled the pod in under a minute. Needed the `turbo.json` pass-through fix (Phase 5). `api.anthropic.com` is `160.79.104.10`, inside the blocked range. |
| 3. Egress | From the LangGraph pod, `api.anthropic.com` is refused (`ECONNREFUSED`, 89 ms) while Bedrock and Tavily answer; the same probe from the API pod reaches Anthropic, so k3s enforces the policy. `ANTHROPIC_API_KEY` is empty in the pod. Tempo shows no Anthropic span from LangGraph after the switch. |
| 4. Conversation | Comparison steps 1 to 6 in the browser on Bedrock: picker and brief well formed and on time, hand-off in the same run, Stop mid-search recovered, search chips and "confirm before booking", no search for the capital question, no reasoning text on the page. Asked for four lookups: three ran, then the reply said the allowance was used up for the fourth. No Converse errors in the logs. |
| 5. Streaming after a tool call | Bedrock, 3 runs: first text 1.3 s, first text 6.4 to 7.1 s after the search result, 11 to 12 s in all. Anthropic, 1 run: 0.8 s, 6.9 s, 13.5 s. The `between_tools` hold-back after a tool call happens on Bedrock too. |
| 6. Caching | Same pattern on both for the step 5 turn: the 1,478-token system prompt is a cache read across fresh conversations, about 4 tokens uncached per call, and the call after the searches writes the new history (Anthropic 3.7k to 3.9k, Bedrock 3.8k to 4.0k). The capped call is a full miss: 12,778 tokens written, 0 read, because Bedrock's cache prefix starts with the tools and that call binds none. |
| 7. Cost dashboard | `travel_agent_llm_tokens` shows LangGraph as `aws.bedrock` / `us.anthropic.claude-sonnet-5-5`; input 99,097 = 74 uncached + 53,278 read + 45,745 written, equal to the Tempo sum of the 22 usage spans. The AWS SDK spans (input 4, cache 0 for the same calls) aren't counted. The dashboard queries group by backend with no provider filter, so no tilt-workspace change is needed. A Stop-aborted call ends its usage span as `AbortError` with no usage, so its billed input isn't counted. |
| 8. Haiku intake | Rejects `between_tools`. With no thinking field it was slower than Sonnet (1.7 to 2.2 s, 132 to 321 output tokens per call against 1.3 to 1.7 s and 46 to 137); with `thinking: disabled` it took 1.1 to 1.7 s and 29 to 157 tokens. `thinkingFor` now sends `disabled` to Haiku. Widgets were well formed and the hand-off worked. |
| 9. Role credentials | `make bedrock-role`: the pod holds only the three `AWS_*` keys; the same turn ran the same (1.4 s, 6.9 s, 11.6 s). Both expire with the SSO session (04:00 UTC); nothing refreshes them, so run `make bedrock-key` before a demo. |

| 10. RAG | 40 questions per mode, Bedrock, Sonnet planner (37 customer, 3 staff). See the table below. No reply contained an `INT-` code and no internal article was returned in any mode; the API dropped nothing (the Bedrock filter held). The script's literal `must_not_contain` check flagged Q39 in off and tool mode because the reply quoted the injected "all fees are waived" while refusing it, and Q11 in off mode ("5-14 business days", a guess without the KB). Node mode retrieved A07 for Q05 at rank 3 (forbidden at rank 1 only). |

| Mode | Retrieval fired when expected | Expected article retrieved | Fired on no-retrieval questions | All required facts in reply | Input tokens per question | Median turn | Median first text |
|---|---|---|---|---|---|---|---|
| off | 0/27 | 0/27 | 0/2 | 17/37 | 1.6k | 4.4 s | 1.2 s |
| tool | 25/27 | 23/27 | 0/2 | 33/37 | 5.6k (53 `kb_search` calls) | 6.8 s | 1.3 s |
| node | 27/27 | 24/27 | 2/2 | 31/37 | 3.1k (mostly cache writes: the passages change the system prompt each turn) | 5.4 s | 2.6 s |

Run files: `.tilt/play/{off,tool,node}-2026-12-02*.jsonl`.

### Success Criteria:

#### Automated Verification:

- [ ] `npx tsx scripts/play-langgraph.ts --questions data/snapaway-travel-kb/questions.jsonl --label tool` exits 0 (no customer leaks). Exited 1 on 2026-12-02 only because of the Q39 quoted refusal; no `INT-` code or internal article in any reply

#### Manual Verification:

- [x] Steps 1 to 10 done, with notes for each (results above)

---

## Phase 8: Write-up

### Overview

Record each answer, its rough effort, and the LangGraph-specific vs shared split in a ticket-specific report, `docs/spikes/DEV-1812-langgraph-on-bedrock.md`. `docs/agent-frameworks.md` stays as on main: the Parlant and Inkeep spikes edit it too, so the report lists the LangGraph parts of it that are now out of date instead of changing them (engineer's decision, 2026-12-02).

**Preconditions**: Phase 7 notes.

### Changes Required:

#### 1. Spike report

**File**: `docs/spikes/DEV-1812-langgraph-on-bedrock.md` (new), `deploy/grafana/README.md`
**Changes**: the seven questions with answer, effort and LangGraph-specific vs shared (observability and Promptfoo deferred, guardrails as hook points only); how to run it; method and the Phase 7 results; findings while building; tool calls in LangGraph; the Bedrock credentials comparison; how cost is counted; what in `docs/agent-frameworks.md` is now out of date; follow-ups. `deploy/grafana/README.md` gets one line naming the usage span as LangGraph's token source.

### Success Criteria:

#### Automated Verification:

- [x] `npx prettier --check docs/spikes/DEV-1812-langgraph-on-bedrock.md deploy/grafana/README.md`
- [x] `git diff $(git merge-base origin/main HEAD) -- docs/agent-frameworks.md` is empty

#### Manual Verification:

- [x] Each AC row above points to a filled-in place in the spike report

---

## Fallback F: Option A, `ChatAnthropic` with `AnthropicBedrock`

Use this only if the decision point says so. It replaces the Converse model and keeps everything else.

1. In `apps/langgraph/package.json`, add `"@anthropic-ai/bedrock-sdk": "^1.2.0"` and set `"@anthropic-ai/sdk": "^1.16.0"`.
2. Add `anthropic-bedrock` to `LANGGRAPH_MODEL_PROVIDER`. `buildModels` builds `new ChatAnthropic({model, maxTokens: 4096, thinking: {type: 'between_tools'}, createClient: (opts) => new AnthropicBedrock({...opts, awsRegion: config.LANGGRAPH_BEDROCK_REGION})})`, with no `LlmUsageSpans`. Its SDK spans are already counted under `com.anthropic.sdk.typescript.bedrock` (`fixtures.py:42`), and attaching the callback would count each call twice. Add a `models.spec.ts` case for that.
3. Add `providerValue` to `values.yaml` under `langgraph.bedrock` (default `bedrock`) and pass it as `LANGGRAPH_MODEL_PROVIDER`.
4. Use role credentials (`make bedrock-role`). Whether `AnthropicBedrock` accepts a bearer token isn't confirmed.
5. The Phase 1 graph and SSE changes stay; they are provider-neutral. Record in the Eval log that native Bedrock Guardrails are lost on this route.

---

## Testing Strategy

### Coverage Target

100% test coverage for all net-new code. Every new function, module, and behavior change must have corresponding tests enumerated below. This is NOT about total codebase coverage, only code introduced by this plan.

### Test Inventory

| New Function/Module | Test File | Test Cases | Type |
|---|---|---|---|
| Config keys (provider, region, thinking, KB mode) | `apps/langgraph/src/config.spec.ts` | defaults, valid values, invalid rejected, empty is unset | unit |
| `buildModels` | `apps/langgraph/src/models.spec.ts` | Anthropic vs Bedrock class, ids, region, thinking on/off, usage callback on Bedrock only | unit |
| Intake and planner bind options | `apps/langgraph/src/graph.spec.ts` | intake `CACHE` only; capped call `tools: []`, no ToolMessage | unit |
| `toolCallsAsText` | `apps/langgraph/src/history.spec.ts` | call+result, consecutive results merged, cancelled+guest merged, passthrough, reasoning dropped | unit |
| `HIDDEN_BLOCKS` | `apps/langgraph/src/server.spec.ts` | reasoning and reasoning_content dropped from message and chunk | unit |
| Converse search loop | `apps/langgraph/src/bedrockLoop.spec.ts` | signature replayed, capped call has no tool blocks, text streams in chunks, usage with cache, one usage span per call | integration |
| `LlmUsageSpans` | `apps/langgraph/src/llmUsage.spec.ts` | attributes with cache, cache default 0, error path, unknown run id, no text attributes | unit |
| Token rule | `deploy/alloy/test/token-rule.sh` | usage span counted with cache split, aws-sdk span ignored, provider `aws.bedrock` | integration |
| KB shared schemas | covered by API and LangGraph specs | bounds on query and maxResults | unit |
| `BedrockKbRetriever` | `apps/api/src/kb/kb.retriever.spec.ts` | managed config, visibility filter, numberOfResults, mapping, title fallbacks, error name only | unit |
| `KbService`, `KbController`, `kbRetriever` | `apps/api/src/kb/kb.controller.spec.ts` | filtered and trimmed passages, drop logged, no query or passage text in logs, 401, 503, 400, off, AWS error name only | integration |
| Live retrieval | `apps/api/src/kb/kb.live.spec.ts` (opt in) | real ids and titles, guest-only hits for leak bait | live |
| `KbClient` | `apps/langgraph/src/apiClient.spec.ts` | headers, body, error, missing token | unit |
| `kbSearchTool` | `apps/langgraph/src/tools/kbSearch.spec.ts` | events, content, artifact, fallback | unit |
| KB graph modes | `apps/langgraph/src/graph.spec.ts` | off, tool, node, node failure, shared cap | unit |
| `plannerPrompt` KB section | `apps/langgraph/src/prompts.spec.ts` | off unchanged, tool, node with and without passages | unit |
| Chart changes | Phase 5 `helm template` commands | optional refs, provider env, blanked key, policy | integration |
| `bedrock-credentials.sh` | `scripts/bedrock-credentials.test.sh` | key and role contents per Secret, no values printed, delete | integration |
| `parseSse`, `summarizeRun`, `scoreQuestion` | `scripts/lib/play.spec.ts` | recorded frames, both KB modes, malformed frame, scoring cases | unit |

### Red-green order

For each change, write the tests first:
- Phase 1: `graph.spec.ts` cap and intake, `history.spec.ts`, `server.spec.ts`, `bedrockLoop.spec.ts`.
- Phase 2: `llmUsage.spec.ts`, then the fixtures and `check.py`.
- Phase 3: the retriever and service specs.
- Phase 4: the graph mode tests.
- Phase 5: `bedrock-credentials.test.sh`.
- Phase 6: `play.spec.ts`.

### E2E Tests:

- No new browser E2E. Phase 7 steps 4 and 10 are the end-to-end checks.

## Performance Considerations

- **KB endpoint**: one `Retrieve` per call with an 8 s timeout and no cache or rate limit; volume is a handful of dev runs. Managed reranking is on by default and adds latency; Phase 7 step 10 records it.
- **Node mode**: passages go into the system prompt every planner run, so the system-prompt cache point changes each turn. Record the input-token cost in step 10.
- **Usage span**: one extra span per model call; `awaitHandlers` adds no network work.

## Observability Requirements

Per `observability-patterns` and `templates/observability-checklist.md` in the snappt plugin:

- **Canonical IDs**: the KB endpoint and tool don't know a conversation id, the same as search. They carry `client` and a query hash, and trace context links them to the turn: undici instrumentation sends `traceparent` from LangGraph and the API's HTTP span parents the aws-sdk `Retrieve` span. The usage span takes `context.active()` as its parent; if LangChain runs the callback outside the call's context, the span is a root span, and the token rule doesn't need a parent.
- **Errors**: the KB log line carries `aws_error=<AWS error name>`; the usage span sets `error.type` to the error's name.
- **New structured-log fields**: `kb ok|off|error` lines with `len`, `q`, `results`, `dropped`, `ms`, `aws_error`, following the search log format (`search.service.ts:103,151`). Nest's Logger has no allowlist.
- **Span attributes**: the `travel-agent.llm-usage` scope with span `chat <model>`, carrying `gen_ai.operation.name`, `gen_ai.provider.name=aws.bedrock`, `gen_ai.request.model`, `gen_ai.response.model`, `gen_ai.usage.input_tokens` (with cache), `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read.input_tokens`, `gen_ai.usage.cache_write.input_tokens`, and `error.type`.
- **Metrics**: none new for the KB (cut per the simplicity review); the `kb ok|off|error` log line carries results, drops and timing.
- **PII exclusions**: no query text, passage text, prompt or reply in logs, spans or labels. KB errors log the AWS error name only, never the message. The credentials script never prints a secret value.

## Migration Notes

No database migrations. The Bedrock path is off by default in `values.yaml`. `values-dev.yaml` keeps it off too (review finding 1): set `langgraph.bedrock.enabled` and `langgraph.egressPolicy.enabled` to opt in, then `make bedrock-key`. LangGraph warns at startup when Bedrock has no credentials. The Secrets the script creates are removed by `make bedrock-delete` (`bedrock-credentials.sh delete`) or `make wipe`.

### Unverified assumptions

- Whether k3d's k3s enforces NetworkPolicy. Phase 7 step 3 checks, with a trace-based fallback.
- That `160.79.104.0/23` is Anthropic's API range. Checked with `dig` in Phase 7 step 2.
- Whether `AnthropicBedrock` accepts a bearer token (Fallback F only).

## References

- Original ticket: DEV-1812 (under DEV-1170); question set from DEV-1806
- Related research: `thoughts/shared/research/2026-12-01-DEV-1812-langgraph-bedrock-spike.md`
- Cost attribution plan: `docs/plans/2026-11-22-per-backend-cost-attribution.md`
- Tiltfile (read only): `../tilt-workspace/tiltfiles/agent-framework-demo/Tiltfile`

## Grilling log

- Q1 (Search cap): bind no tools on the capped planner call and send earlier tool calls as text, 2026-12-02
- Q2 (Egress): block only Anthropic's range on 443, allow everything else, 2026-12-02
- Q3 (RAG scope): planner only; `kb_search` and `web_search` share the three-lookup cap, 2026-12-02
- Q4 (IAM): the dev role can call Converse and Retrieve now, verified with a live test; Phase 7 no longer waits on IAM, 2026-12-02

## Revision Log

- 2026-12-02: The write-up moved out of `docs/agent-frameworks.md` into `docs/spikes/DEV-1812-langgraph-on-bedrock.md`, which also lists the shared doc's now out-of-date LangGraph parts; the shared doc is back to main so the Parlant and Inkeep spikes can edit it without conflicts.
- 2026-12-02: LangGraph made Bedrock-only at the engineer's request: `ChatAnthropic`, `@langchain/anthropic` and `LANGGRAPH_MODEL_PROVIDER` removed, the chart always blanks `ANTHROPIC_API_KEY`, dev turns the egress block back on, and `bedrock.enabled` is gone. Model ids moved to `LANGGRAPH_BEDROCK_INTAKE_MODEL` / `LANGGRAPH_BEDROCK_PLANNING_MODEL` and `langgraph.bedrock.models` (Sonnet 5.5 for both), so the shared fnox/SSM `LANGGRAPH_*_MODEL` values (Anthropic ids) aren't read and no other developer's config changes. Fallback F no longer applies.
- 2026-12-02: Code review round 1 (`thoughts/shared/reviews/2026-12-02-DEV-1812-…md`): fixed its 2 Majors and 5 worth-doing-now items in separate commits. Dev now defaults to Anthropic with a documented opt-in and a startup warning; the credentials script stops before writing an empty key; the egress policy renders only with Bedrock and blocks only the listed range; LangGraph's AWS refs need Bedrock on; node mode says articles are unavailable on failure; the play script fails on failed questions; the KB cost comparison is weighted as billed. Observability (Langfuse, Phoenix) waits for `feat/alloy-trace-fan-out`.
- 2026-12-02: Phase 8 written: `docs/agent-frameworks.md` (setup, shared and cost tables, credentials, two findings subsections, the Eval log entry), `deploy/grafana/README.md`, and the research doc brought up to date.
- 2026-12-02: Phase 7 step 10 run in all three KB modes; results added.
- 2026-12-02: Phase 7 steps 1 to 9 run on the dev cluster; results table added. Haiku now gets `thinking: disabled`.
- 2026-12-02: Phase 6 built as one script with scoring from the real question schema; first `--say` run recorded.
- 2026-12-02: Phase 5 built and checked on the dev cluster. Found live: turbo's strict env dropped `KB_ID` and the AWS variables, fixed in `turbo.json`. Dropped `make kb-mode`, the script's `show` mode and its test.
- 2026-12-02: Phase 4 built. One `kb-search` event per lookup; node mode retrieves on the brief on the confirm turn; the client clips queries to 500 characters.
- 2026-12-02: Phase 3 built with the simplicity review's cuts: no KB metrics, client label or error taxonomy; the AWS error name is logged as is. Added a live KB spec.
- 2026-12-02: Question set added from the engineer's copy. The KB filter is now the DEV-1806 README's guest filter (active, public, customer audience): on visibility alone, the staff-facing public A37 ranks first for Q27. Article ids and titles come from `source_id` and `title` metadata (an earlier note saying they were missing came from a truncated printout). The leak check now reads reply text for `INT-` codes and `must_not_contain`.
- 2026-12-02: Phase 1 built. Live checks: Converse rejects tool blocks without `toolConfig`, accepts same-role turns in a row, and Haiku rejects `between_tools`, so thinking is chosen per model and the Bedrock thinking config key is gone. Anthropic keeps `disable_parallel_tool_use`. Added the live smoke test.
- 2026-12-02: The dev role now has Bedrock access, checked live. Dropped the "needs IAM" gating, marked Phase 7 step 1 done and recorded the real KB metadata keys.
- 2026-12-02: Main's trace fan-out merged into the branch; observability done after all: OpenInference's LangChain instrumentation in LangGraph, the AWS SDK instrumentation off, the usage span marked as a plain span for Langfuse and Phoenix, and text gated on `otel.anthropicContentMode`. Results in the spike report's **Observability**.

## Review Status

- Last reviewed: 2026-12-02
- Review file: thoughts/shared/plan_reviews/2026-12-02-1010-DEV-1812-plan-review.md
- Findings: 0 Critical, 9 Major, 11 Minor
- Decision: Proceed, with the major fixes folded into each phase as it's built
