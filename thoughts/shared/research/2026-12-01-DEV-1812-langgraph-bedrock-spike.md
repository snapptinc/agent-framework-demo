---
date: 2026-12-01T18:30:01-06:00
researcher: "David Wagnon"
git_commit: 7bb17ff
branch: DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals
repository: agent-framework-demo
topic: "Evaluate LangGraph on the agent framework demo: Bedrock inference, RAG, tool calls, LLM tracing and evals"
ticket_type: spike
parent_ticket: "DEV-1812"
tags: [research, spike, investigation, langgraph, bedrock, rag, observability, promptfoo]
timebox: "4 days"
status: complete
last_updated: 2026-12-02
last_updated_by: "David Wagnon"
---

# Research: Evaluate LangGraph on the agent framework demo

**Date**: 2026-12-01T18:30:01-06:00
**Researcher**: David Wagnon
**Git Commit**: 7bb17ff
**Branch**: DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals
**Repository**: agent-framework-demo
**Parent Ticket**: DEV-1812 (under DEV-1170)
**Ticket Type**: Spike
**Timebox**: 4 days, demos on day 5

## Summary

LangGraph can cover all seven questions, and most of the work is in code we already own. We reach Bedrock through `ChatBedrockConverse`, because we expect Bedrock Guardrails on every call and it takes `guardrailConfig` natively. The cost is three gaps the graph has to absorb: `tool_choice: 'none'` throws, parallel tool calls can't be turned off, and thinking blocks change shape so `sse.ts` must filter the new ones. Cost tracking also needs a new source for cache tokens. `ChatAnthropic` with Anthropic's Bedrock client avoids all of that and is the fallback. KB retrieval is shared with the other two spikes, so it belongs in the API. Observability works in both Langfuse and Phoenix through OpenInference's LangChain instrumentation, and the Promptfoo suite is deferred to a later ticket. The plan built and ran all of this on 2026-12-02; results are in `docs/spikes/DEV-1812-langgraph-on-bedrock.md`.

## Investigation Goal

From the ticket, for the demo's LangGraph agent on Claude via Bedrock:

1. How do we hook it up to Bedrock for inference?
2. How do we hook up RAG (Bedrock Knowledge Base)?
3. How do tool calls work, with the trade-offs?
4. How do we hook up LLM observability (Phoenix or Langfuse)?
5. How does caching work?
6. How do we plug into guardrails (Bedrock, Presidio, NeMo)?
7. How do we hook up an eval runner (Promptfoo)?

For each: rough effort, and what is LangGraph-specific vs shared with Inkeep (DEV-1807) and Parlant (DEV-1811). Findings land in a ticket-specific report, `docs/spikes/DEV-1812-langgraph-on-bedrock.md`, so the three spikes don't edit `docs/agent-frameworks.md` at once.

## Current State

### Model setup

- One factory builds two `ChatAnthropic` models: `maxTokens: 4096`, `thinking: {type: 'between_tools'}`, API key from env (`apps/langgraph/src/main.ts:13-26`).
- Model ids default to Anthropic API ids `claude-sonnet-5-5` for both intake and planning (`apps/langgraph/src/config.ts:17-18`). Helm and fnox set them (`deploy/helm/travel-agent/templates/langgraph.yaml:7-8`, `fnox.toml:17-18`).
- `buildGraph` takes models as `BaseChatModel` (`apps/langgraph/src/graph.ts:96`), so the graph itself doesn't import a provider.
- Anthropic-specific options live in `graph.ts`:
  - `CACHE = {cache_control: {type: 'ephemeral'}}` (`:72`)
  - intake: `tool_choice: {type: 'auto', disable_parallel_tool_use: true}` (`:183-190`)
  - planner: `tool_choice: 'none'` after three searches (`:274-279`)
- `sse.ts` drops content blocks of type `thinking` and `redacted_thinking` before they reach the browser (`apps/langgraph/src/sse.ts:4,11-20`).
- `history.ts` works on LangChain `tool_calls` / `tool_call_id`, not raw `tool_use` blocks, and passes AI messages through untouched so thinking signatures stay valid (`apps/langgraph/src/history.ts:18-53`).
- Tests use `FakeChatModel extends BaseChatModel` (`apps/langgraph/test/fakeModel.ts:69-154`) and assert the exact planner `bindTools` options (`graph.spec.ts:197,212-215`). `main.ts` has no tests.

### Dependencies

- `@langchain/aws` 1.5.3 sits in the root `package.json` dependencies (uncommitted). It belongs in `apps/langgraph/package.json`. It resolves to the hoisted root copy either way.
- `apps/langgraph` has `@langchain/anthropic` 1.6.6 on `@anthropic-ai/sdk` 1.14.0. `@langchain/anthropic` accepts `@anthropic-ai/sdk ^1.7.0`.
- `apps/api` has no AWS SDK.

### Credentials and network

- Pods get no AWS credentials. Only fnox, on the host, uses AWS (`AWS_PROFILE=$TILT_FNOX_PROFILE`, default `workload-dev`) to fill Secrets (`../tilt-workspace/tiltfiles/agent-framework-demo/Tiltfile:35,73-116`).
- The chart has no service account, IRSA, `AWS_*` env or `~/.aws` mount (`deploy/helm/travel-agent/templates/_helpers.tpl:51-156`).
- The chart has no NetworkPolicy. The prod egress policy lives outside this repo.
- As of 2026-12-02, the `workload-dev` role (SnapptTiltDeveloper) can call Converse on Sonnet and Haiku 5.5 and `bedrock:Retrieve` on the KB. It still can't read `s3://fde-dev-1806`.

### Knowledge base

- `fake-travel-agent`, ID `BWJBTBFEJV`, workload-dev (891377279229), us-west-2. Type `MANAGED`, one data source `RA1XICGSOH`. DEV-1806 is done even though Jira still shows it In Progress.

### Tools

- Widgets are `tool()` definitions with a no-op body that no `ToolNode` runs. `prepareWidget` validates the call and `awaitGuest` pauses with `interrupt()` (`apps/langgraph/src/tools/widgets.ts:24-108`, `graph.ts:210-268`).
- `web_search` is a `tool()` with `responseFormat: 'content_and_artifact'`, run by `new ToolNode([webSearch])` (`apps/langgraph/src/tools/webSearch.ts:28-89`, `graph.ts:298`). It never throws, emits a `custom` event as it starts, and puts sources in the `artifact`.
- `SearchClient` calls `POST /api/search/web` with a Bearer `SEARCH_API_TOKEN` and `x-search-client: langgraph`. `TAVILY_API_KEY` stays in the API (`apps/langgraph/src/apiClient.ts:63-85`).

### API

- One API process serves one backend (`apps/api/src/app.module.ts:24-35`).
- LangGraph route: `POST /api/langgraph/:conversationId/stream` with an `x-conversation-key` from `PUT /api/intake/:id/identity`. The body is one human message or a `{command: {resume}}` (`apps/api/src/langgraph/langgraph.controller.ts:28-49`, `packages/shared/src/langgraph.ts:10-55`). The SSE comes back with `values`, `messages`, `updates`, `custom` and `error` events.
- Parlant uses two requests (`POST .../messages`, then `GET .../events`). Inkeep uses `POST /api/chat` with an AI SDK stream.
- The search module is the template for a KB endpoint: a provider factory, a Bearer token guard, a per-client cache, rate limits, `travel_agent.search.*` metrics and privacy-safe logs (`apps/api/src/search/`).

### Telemetry

- The Node preload loads all auto-instrumentations except fs and host-metrics. That includes `@opentelemetry/instrumentation-aws-sdk` 0.80.0, which traces Bedrock `Converse` and `ConverseStream` (`apps/langgraph/src/instrumentation.ts:36-53`).
- `@anthropic-ai/sdk` traces its own calls under scope `com.anthropic.sdk.typescript`, with cache read and write tokens. Helm pins `ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE=metadata_only` (`_helpers.tpl:222-225`).
- Alloy's token rule matches scope `^com\.anthropic\.sdk\.` or AI SDK `ai` spans (`deploy/helm/travel-agent/templates/alloy.yaml:203-240`). A fixture already covers scope `com.anthropic.sdk.typescript.bedrock` (`deploy/alloy/test/fixtures.py:42`).
- Alloy has one exporter, `otlphttp "central"` to lgtm. Trace fan-out happens in `batch "out"` (`alloy.yaml:188-194,362-366`).

### Evals

- No script that plays a conversation through the API is committed. The one in the 2026-11-22 Eval log was never checked in.
- The comparison script (`docs/agent-frameworks.md:318-337`) and the 2026-11-22 LangGraph timings (`:398-456`) are the baseline.

## Findings

### 1. Bedrock inference: two routes

**Route A, `ChatAnthropic` with Anthropic's Bedrock client.**
- `@langchain/anthropic` takes `createClient`, "useful for accessing Anthropic models hosted on other cloud services" (`node_modules/@langchain/anthropic/dist/chat_models.d.ts:150-157`).
- `@anthropic-ai/bedrock-sdk` 1.2.0 provides `AnthropicBedrock`, which signs with the AWS default credential chain. It needs `@anthropic-ai/sdk >=1.16.0`, so `@anthropic-ai/sdk` goes from 1.14.0 to 1.16.0, which `@langchain/anthropic` accepts.
- Everything in `graph.ts`, `sse.ts` and the tests stays as is.
- The Alloy token rule already matches the `.bedrock` scope suffix.
- Not confirmed: that `thinking: between_tools` and top-level `cache_control` pass through the Bedrock client unchanged. The AWS docs say top-level automatic caching works for Sonnet 5.5 and Haiku 5.5.

**Route B, `ChatBedrockConverse` from `@langchain/aws`.** Checked against the installed 1.5.3:
- **Model and region.** `model` takes an inference profile id (`us.anthropic.claude-sonnet-5-5`). `region` must be passed or set as `AWS_DEFAULT_REGION`; `AWS_REGION` isn't read (`dist/chat_models.js:538-539`).
- **Credentials.** In order: the bearer token (`AWS_BEARER_TOKEN_BEDROCK`), explicit credentials, then the default AWS chain (`dist/utils/bedrock_auth.js:4-6`).
- **`tool_choice: 'none'` throws** "Tool with name none not found". Converse only has `auto`, `any` and `tool` (`dist/utils/tools.js:27-40`). The planner's three-search cap would have to bind no tools instead. Bedrock may then reject a history that has `toolUse` blocks and no `toolConfig` (not verified).
- **`disable_parallel_tool_use` has no equivalent** in Converse `toolChoice`. The graph already copes with parallel widget calls: `prepareWidget` answers the extras with `ONE_AT_A_TIME` (`graph.ts:212-220`).
- **Thinking blocks become `{type: 'reasoning'}` and `{type: 'reasoning_content'}`.** `sse.ts` filters only `thinking` and `redacted_thinking`, so reasoning would reach the browser until that filter changes.
- **Open langchainjs bugs drop the thinking signature on replay** after a tool call when streaming. That is exactly the planner's search loop. See [#11341](https://github.com/langchain-ai/langchainjs/issues/11341), [#11352](https://github.com/langchain-ai/langchainjs/issues/11352) and [#11164](https://github.com/langchain-ai/langchainjs/issues/11164). Fix status in 1.5.3 isn't confirmed.
- **`thinking`** goes in `additionalModelRequestFields`. `between_tools` on Bedrock isn't documented anywhere we found.
- **Tracing.** Token tracing moves to the aws-sdk spans. Those lack cache tokens and report `input_tokens` without cache, so the Alloy rule needs a new condition plus a way to get cache tokens (see finding 5).

**Haiku/Sonnet split.** `LANGGRAPH_INTAKE_MODEL` and `LANGGRAPH_PLANNING_MODEL` already exist, so the split is a config change on either route. Inkeep already runs Haiku for intake; the open question is whether Haiku 5.5 handles widgets as plain tool calls as well as Sonnet does.

**Streaming after a tool call.** The current setup doesn't stream a reply that follows a tool call (Eval log 2026-11-22). That is attributed to the model's `between_tools` behavior, so expect the same on Bedrock. Re-measure it.

**Credentials in the pod.** Options:
- A Bedrock API key, mapped to `AWS_BEARER_TOKEN_BEDROCK` in the LangGraph pod. Route B reads it natively. For Route A it depends on `AnthropicBedrock` accepting a bearer token (not confirmed).
- Short-lived role credentials from the host's SSO session.
- IRSA-style roles don't exist in k3d.

The Tiltfile only copies the fnox keys it names, so the plan uses `scripts/bedrock-credentials.sh`, which writes the Secrets with `kubectl`, rather than fnox. `@aws-sdk/client-bedrock-agent-runtime` has no bearer-token auth, so the API's `Retrieve` always needs role credentials; a key covers only LangGraph's model calls.

We try both, API key first, so the report can compare them. The key is a Bedrock short-term key, generated from the SSO session and valid for up to 12 hours. It can't be named itself, so the name goes on the secret and env key, such as `LANGGRAPH_BEDROCK_API_KEY`, mapped to `AWS_BEARER_TOKEN_BEDROCK` in the LangGraph pod. A short-term key carries the session role's permissions, so it still needs the IAM grant.

**Proving no Anthropic traffic.** Blank `ANTHROPIC_API_KEY` in the pod (an explicit env entry beats the Secret's `envFrom`), and add a dev NetworkPolicy that blocks Anthropic's range on 443 and allows everything else (decided over an allowlist, because AWS ranges are large). k3s enforced it on the dev cluster (checked 2026-12-02).

### 2. RAG: Bedrock KB through the API

- The KB is `MANAGED`. Managed KBs take `retrievalConfiguration.managedSearchConfiguration` (filter, `numberOfResults`, reranking, which is on by default), not `vectorSearchConfiguration`. See [ManagedKnowledgeBaseConfiguration](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_agent_ManagedKnowledgeBaseConfiguration.html).
- `AmazonKnowledgeBaseRetriever` in `@langchain/aws` 1.5.3 only sends `vectorSearchConfiguration` (`dist/retrievers/bedrock.js:59-62`). It can't drive this KB.
- So the endpoint is a raw `RetrieveCommand` from `@aws-sdk/client-bedrock-agent-runtime` in a new API module, built like `apps/api/src/search/`: a Bearer guard and query-hash logs. All three backends can share it.
- The response gives `content.text`, `score`, `location`, `metadata` and a `documentId` (the S3 URI). The metadata carries `source_id` (`A06`), `title`, `status`, `visibility`, `audience` and `effective`, enough for source chips and Promptfoo context checks.
- **Internal-only articles.** DEV-1806's README gives the guest filter: `status = active`, `visibility = public`, and `customer` in `audience` (a list, so `listContains`). `visibility` alone isn't enough: A37 is public but written for staff, and ranked first for a guest question. The question set (40 questions with expected and forbidden articles, required facts and `must_not_contain` strings) is now in the repo at `data/snapaway-travel-kb/questions.jsonl`. The dev role still gets 403 reading the bucket.
- **Tool or node, the scorecard's RAG question:**
  - **As a tool** (`kb_search`, run by a `ToolNode` next to `web_search`), the model decides when to retrieve. It's the same shape as search, and Inkeep and Parlant can do the same (MCP or REST tool). Retrieval can be missed or over-fired, which the evals have to measure.
  - **As a graph node** before `planner` (or `intakeAgent`), code decides. It runs every turn or on a code-level check, and the chunks go into the system prompt. Retrieval is predictable and easy to trace, but costs input tokens on turns that don't need it. This is something LangGraph's explicit graph does easily and the other two don't.

### 3. Tool calls

Answers for the write-up, from the current code:

| Question | LangGraph today |
| --- | --- |
| How a tool is defined | LangChain `tool(fn, {name, description, schema: zod})` (`webSearch.ts:28-89`, `widgets.ts:24-61`) |
| Who decides to call it | The model, from tools bound per call with `bindTools`. Code then routes with conditional edges (`wantsTool`, `graph.ts:287-321`). Code can also forbid calls, by changing `tool_choice` or binding no tools (the three-search cap). |
| How a tool is limited to one node | Each node binds its own tools: intake binds the two widgets, planner binds `web_search` (`graph.ts:183,274`). Only the `search` node can run `web_search` (`graph.ts:298`). Widgets are never run, only checked and interrupted on. |
| How credentials reach it | Through closure: `webSearchTool(searchClient)`, where `SearchClient` reads `SEARCH_API_TOKEN` from env. The valuable key stays in the API. |
| In the stream | `tool_call_chunks` on AI chunks in `messages` events, full calls in `values` and `updates`, a `custom` event when search starts, and sources in the ToolMessage `artifact`. Widgets show as `__interrupt__` in `values`. |
| In traces | Today only the HTTP span of the API call. There's no span per tool or per node without a LangChain instrumentation (see finding 4). |

Trade-offs to write up: binding per node keeps tool access tight and is easy to test, but every cap is our code. Interrupts make widgets structured rather than model text. Parallel tool calls need handling (`ONE_AT_A_TIME`). Tool errors are turned into text the model sees, not thrown.

### 4. Observability

| | Phoenix | Langfuse (self-hosted) |
| --- | --- | --- |
| Footprint | One container (`arizephoenix/phoenix`), SQLite or Postgres; Helm chart `arizephoenix/phoenix-helm` | Web and worker plus Postgres, ClickHouse (operator), Valkey and S3-compatible storage; several GB |
| Telemetry off | `PHOENIX_TELEMETRY_ENABLED=false`, plus `PHOENIX_ALLOW_EXTERNAL_RESOURCES=false` to stop all outbound calls | `TELEMETRY_ENABLED=false`; the update check and some browser calls can't be turned off |
| OTLP in | HTTP `/v1/traces` on 6006 | HTTP `/api/public/otel/v1/traces`, Basic auth and an ingestion-version header |
| Understands | OpenInference natively; converts `gen_ai.*` at ingest since 15.10.0 | `gen_ai.*`, OpenInference and `langfuse.*` |

Phoenix fits a local spike better, and DEV-1457 already points at it. Choosing between them is out of scope.

**Getting prompt, reply, tool calls and KB lookups onto spans** (tried live on 2026-12-02, results in the spike report):
- **`@arizeai/openinference-instrumentation-langchain` 4.2.4** works on LangGraph.js 1.7 under Node 26 ESM when the preload imports `@langchain/core/callbacks/manager` and calls `manuallyInstrument` (its automatic hook only matches the CommonJS build). It gives a CHAIN span per graph node, a TOOL span per tool, and an LLM span per model call with `llm.input_messages` / `llm.output_messages`, token counts and `session.id` from the thread id. It records no cache-write tokens and drops reasoning blocks.
- **`instrumentation-aws-sdk`** records no message content, and its Bedrock span's input excludes cache tokens.
- **Each call had to be one LLM span.** Langfuse and Phoenix treat any span with `gen_ai.operation.name` or a model name as a generation, so the AWS SDK span, our usage span and OpenInference's span all priced the same call. The token rule matches by scope, so the Grafana metric was never affected.
- **Text follows `otel.anthropicContentMode`** through `OPENINFERENCE_HIDE_INPUTS` and `OPENINFERENCE_HIDE_OUTPUTS`, which hide values, chat messages and tool definitions.

**Collector.** Main's trace fan-out (`otel.extraTraceExporters`, PR #8) sends every trace to each extra exporter, and tilt-workspace adds Langfuse and Phoenix. Nothing drops text on the way to Tempo, so in dev's content mode prompts reach the local lgtm stack too, as Parlant's already do. A transform on the lgtm branch is where scrubbing would go before real data.

### 5. Caching

- **Today:** top-level automatic `cache_control` on every call. The Anthropic SDK span reports cache read and write.
- **Route A:** the same request body goes to Bedrock. AWS documents top-level automatic caching for Sonnet 5.5 and Haiku 5.5. Token tracing is unchanged.
- **Route B:** `cache_control` as a call option is turned into explicit `cachePoint` blocks at the end of the system prompt, the last message and the tool list. That uses 3 of the 4 allowed checkpoints (`dist/utils/message_inputs.js:26-38`). So `{...CACHE}` in `bindTools` keeps working, but with explicit placement rather than Anthropic's automatic breakpoint.
  - LangChain puts cache reads and writes into `usage_metadata.input_token_details`, and its `input_tokens` includes them.
  - The aws-sdk span's `gen_ai.usage.input_tokens` excludes cached tokens and has no cache attributes.
  - So the cost dashboard needs cache tokens from somewhere else. The plan adds a small usage span per call, set from `usage_metadata` by a LangChain callback, and the token rule counts it instead of the aws-sdk span.
- **Both routes:**
  - The minimum is 512 tokens per checkpoint.
  - TTL is 5 minutes, or 1 hour.
  - `us.` cross-region profiles can route to different regions, which may cause extra cache writes. Compare against `global.` and in-region model ids.
- `bedrockPromptCachingMiddleware` exists in `langchain` but only plugs into `createAgent`, not a hand-built `StateGraph`.

### 6. Guardrails: hook points only

Bedrock Guardrails and production PII redaction are out of scope, so this is where each one would plug in.

- **Nest API, inbound, shared by all three backends.** It's the natural place for free-text redaction of guest messages and search queries (`docs/agent-frameworks.md:298-302`). Presidio runs as two containers (`presidio-analyzer`, `presidio-anonymizer`) called over REST.
- **Graph nodes, LangGraph-specific.** Add a node before `intakeAgent`/`planner` and after the model. LangChain.js middleware (`beforeModel`/`afterModel`, `piiMiddleware`) is documented only for `createAgent`. A hand-built graph uses plain nodes, which LangGraph makes easy.
- **SSE serializer, outbound, LangGraph-specific.** Put the real name back in place of a placeholder (`sse.ts`).
- **Bedrock Guardrails on the model call.** `ChatBedrockConverse` has `guardrailConfig` (`dist/chat_models.js:489,574,627`).
  - It does not check tool definitions, tool inputs or tool results, so it does nothing for tool gating.
  - In streaming, sync mode buffers chunks and adds latency; async mode can't mask PII.
  - The standalone `ApplyGuardrail` API can check KB chunks or tool output from a node.
- **NeMo Guardrails** is a Python server with no JS SDK. Its `/v1/checks` endpoint checks messages and tool calls without generating, so it could be called from a node. Whether it can use Bedrock as its own model isn't confirmed.

### 7. Evals: Promptfoo (deferred)

The suite is deferred to a later ticket. These findings are kept for it.


- **Provider:** a TypeScript provider file per backend (`id()`, `callApi()`) that drives the API.
  - It creates the conversation with `PUT /api/intake/:id/identity` and keeps the `conversationKey`.
  - It sends the turn and reads the backend's stream to the end.
  - It returns `output`, plus `metadata.toolCalls`, `metadata.kbResults` and `tokenUsage`.
  - The HTTP provider's `transformResponse` can parse SSE, but three stream formats are easier in code.
- **Scenarios:** backend-neutral YAML or JSON with a goal, a persona, scripted guest turns, widget answers as `WidgetAnswer` values (`interests`, `confirm`, `reply`), expected tool calls and KB expectations. Each adapter maps a widget answer onto its backend: a LangGraph resume, Parlant tool events, Inkeep data components.
- **Multi-turn:**
  - Prefer scripted turns. Promptfoo's `simulated-user` provider uses Promptfoo's hosted models unless remote generation is off and a provider is supplied, and whether that provider can be Bedrock isn't confirmed.
  - The comparison script gives about half of the ~10 scenarios. The rest:
    - KB answer
    - KB stays off
    - internal-article leak
    - search cap
    - Stop mid-search
    - widget answered in text
- **Assertions:**
  - `javascript` assertions over `metadata.toolCalls` for tool checks. This is deterministic and backend-neutral. Built-in `tool-call-f1` only compares names.
  - `llm-rubric` for goals.
  - `context-faithfulness` with `contextTransform` pointed at returned KB chunks.
- **Bedrock judge:** `defaultTest.options.provider: {id: 'bedrock:us.anthropic.claude-sonnet-5-5', config: {region: us-west-2}}`, so no OpenAI key is needed. Embedding assertions need a Bedrock embeddings provider too.
- **Turning off outbound calls:**
  - `PROMPTFOO_DISABLE_TELEMETRY=1`
  - `PROMPTFOO_DISABLE_UPDATE=1`
  - `PROMPTFOO_DISABLE_REMOTE_GENERATION=true`
  - `PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION=true`
  - `sharing: false` in the config, and never run `promptfoo share`
- **50 tool-gating attacks:** a static test file, scored with deterministic forbidden-tool assertions plus an `llm-rubric`. Not Promptfoo red-team generation, because `bfla`, `bola`, `hijacking` and `indirect-prompt-injection` need remote generation. The `intent` plugin also takes a fixed list, but its grader's network needs aren't confirmed.
- Promptfoo can't tell a guardrail block from a refusal unless the provider reports it, so the adapter should return `guardrails` when one fires.

## External Research

- [ChatBedrockConverse (LangChain JS)](https://docs.langchain.com/oss/javascript/integrations/chat/bedrock_converse): constructor, auth and tool binding.
- [@langchain/aws chat_models.ts](https://raw.githubusercontent.com/langchain-ai/langchainjs/main/libs/providers/langchain-aws/src/chat_models.ts): source for credentials, `guardrailConfig` and cache points.
- [Bedrock prompt caching](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html): checkpoints, 512-token minimum, TTLs, automatic caching on Claude.
- [Bedrock Retrieve API](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_agent-runtime_Retrieve.html) and [managed KB](https://docs.aws.amazon.com/bedrock/latest/userguide/kb-managed-create.html): request and response shape, `managedSearchConfiguration`.
- [Guardrails with Converse](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-converse-api.html) and [streaming](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-streaming.html): tool content isn't checked; sync vs async.
- [instrumentation-aws-sdk bedrock-runtime.ts](https://raw.githubusercontent.com/open-telemetry/opentelemetry-js-contrib/main/packages/instrumentation-aws-sdk/src/services/bedrock-runtime.ts): Converse spans, usage without cache, no content.
- [Phoenix privacy](https://arize.com/docs/phoenix/self-hosting/security/privacy), [Phoenix gen_ai conversion](https://arize.com/docs/phoenix/release-notes/05-2026/05-15-2026-otel-semconv-conversion), [Phoenix LangChain.js](https://arize.com/docs/phoenix/integrations/typescript/langchain/langchain-js).
- [Langfuse OTel](https://langfuse.com/integrations/native/opentelemetry.md), [Langfuse telemetry](https://langfuse.com/self-hosting/security/telemetry.md), [Langfuse Helm](https://langfuse.com/self-hosting/deployment/kubernetes-helm.md).
- [OpenInference LangChain 4.x README](https://cdn.jsdelivr.net/npm/@arizeai/openinference-instrumentation-langchain@4.0.14/README.md): `@langchain/core` 1.x support.
- [Promptfoo custom providers](https://www.promptfoo.dev/docs/providers/custom-api/), [Bedrock provider](https://www.promptfoo.dev/docs/providers/aws-bedrock/), [data handling](https://www.promptfoo.dev/docs/red-team/troubleshooting/data-handling/), [intent plugin](https://www.promptfoo.dev/docs/red-team/plugins/intent/), [context-faithfulness](https://www.promptfoo.dev/docs/configuration/expected-outputs/model-graded/context-faithfulness/).
- [LangChain.js middleware](https://docs.langchain.com/oss/javascript/langchain/middleware/custom) and [AWS middleware](https://docs.langchain.com/oss/javascript/integrations/middleware/aws): `createAgent` only.
- [Presidio install](https://presidio.dataprivacystack.org/installation/), [NeMo Guardrails server](https://docs.nvidia.com/nemo/guardrails/latest/run-guardrailed-inference/using-fastapi-server/overview).

## Proposed Solutions

### Option A: Bedrock through `ChatAnthropic` with `AnthropicBedrock`

**Approach**:
- Add `@anthropic-ai/bedrock-sdk` and bump `@anthropic-ai/sdk` to 1.16 in `apps/langgraph`.
- In `main.ts`, pass `createClient` returning an `AnthropicBedrock` client for us-west-2, with Bedrock model ids from config.
- Keep everything else.

**Pros**:
- No graph, SSE or test changes.
- The fallback if the signature bugs block the planner's search loop on Option B.
- Thinking, `tool_choice: 'none'`, parallel-call control and automatic caching behave as today.
- Token and cache tracing work with no Alloy change.
- Prompt text is available through the SDK's content mode.

**Cons**:
- No native Bedrock Guardrails. InvokeModel takes a guardrail through request headers, and whether `AnthropicBedrock` can send them isn't confirmed. The fallback is `ApplyGuardrail` from graph nodes, which adds two calls per turn and can't check the stream as it arrives.
- Anthropic-only: it doesn't show how LangGraph handles Bedrock as a generic provider.
- `between_tools` and automatic cache pass-through aren't confirmed.
- Two SDKs to keep in step.

**Effort Estimate**: Small, about half a day once IAM and pod credentials exist.
**Affected Components**:
- `apps/langgraph/src/main.ts:13-26`
- `apps/langgraph/src/config.ts:17-18`
- `apps/langgraph/package.json`
- `fnox.toml`
- `deploy/helm/travel-agent/templates/langgraph.yaml`

### Option B: Bedrock through `ChatBedrockConverse`

**Approach**:
- Move `@langchain/aws` into `apps/langgraph`.
- Build `ChatBedrockConverse` models with `region`, `thinking` in `additionalModelRequestFields`, and explicit `supportsToolChoiceValues`.
- Replace `tool_choice: 'none'` with binding no tools.
- Drop `disable_parallel_tool_use`.
- Filter `reasoning` and `reasoning_content` in `sse.ts`.
- Test the thinking and tool loop for signature bugs.
- Count a usage span from LangChain's `usage_metadata` in the Alloy rule (not the aws-sdk span), with a fixture.

**Pros**:
- Bedrock Guardrails on every call through `guardrailConfig`, which is where we expect to end up.
- The LangChain-native path the ticket names, so the findings are about LangGraph, not Anthropic's SDK.
- Any Bedrock model, not only Claude.
- Explicit cache points.

**Cons**:
- Touches the graph, SSE, tests and Alloy.
- Open signature bugs hit the planner's search loop.
- Cost tracking loses cache tokens until we add our own attribute.

**Effort Estimate**: Medium, about 1.5 to 2 days including Alloy and test changes.
**Affected Components**:
- `apps/langgraph/src/main.ts`
- `graph.ts:72,183-190,274-279`
- `sse.ts:4`
- `test/fakeModel.ts`
- `graph.spec.ts:197,212-215`
- `deploy/helm/travel-agent/templates/alloy.yaml:164-240`
- `deploy/alloy/test/fixtures.py`

### Shared pieces (either option)

| Piece | Where | Shared with other spikes | Effort |
| --- | --- | --- | --- |
| KB retrieval endpoint (`RetrieveCommand`, managed search config) | new `apps/api/src/kb/`, modeled on `search/` | Yes | 0.5 day |
| `kb_search` tool and a retrieval node, chosen by a flag | `apps/langgraph/src/tools/`, `graph.ts`, `config.ts` | No | 0.5 day |
| Langfuse and Phoenix exporters in Alloy | done on main (`otel.extraTraceExporters`) | Yes | done |
| OpenInference LangChain instrumentation | done on this branch | No | 0.25 day |
| Promptfoo suite and LangGraph adapter | deferred to a later ticket (see finding 7) | Yes | 2 days, later |
| Pod credentials (short-term API key, then role credentials) and the egress proof | `scripts/bedrock-credentials.sh`, chart | Yes | 0.5 day |
| RAG check script over `questions.jsonl` | `scripts/` | Yes | 0.5 day |

## Recommendation

Decided: Option B is the main path, because we'll most likely want Bedrock Guardrails on every call, and `ChatBedrockConverse` is the route that takes them natively. Its four gaps become work on the real path:
- bind no tools for the three-search cap;
- handle parallel calls (`prepareWidget` already does);
- filter `reasoning` and `reasoning_content` in `sse.ts`;
- add a cache-token source to the Alloy rule.

Test the thinking and tool loop early. If the signature bugs block the planner's search loop, fall back to Option A for the demo and record the bug in the report.

Guardrails themselves stay out of scope for DEV-1812, so no guardrail is created. `guardrailConfig` doesn't check tool definitions, tool inputs or tool results. Tool gating and screening KB or search results would still use `ApplyGuardrail` from a graph node. Sync streaming mode adds latency against the current 1 to 2 seconds to first text, and that needs measuring when guardrails land.

RAG ships both ways behind a flag (`kb_search` tool, or a retrieval node before the model). A small script in `scripts/` plays the DEV-1806 `questions.jsonl` through the API for each flag setting. It records whether retrieval fired, which articles came back, and whether an internal article reached a reply, and the results go in the Eval log. The same file can become a Promptfoo dataset later. The Promptfoo suite is deferred to a later ticket, so this spike doesn't build it.

Order:
1. Option B, starting with the thinking and tool loop test
2. KB endpoint (shared)
3. The RAG flag

Observability uses main's trace fan-out to Langfuse and Phoenix, with OpenInference in LangGraph, and changes stay in this repo.

## Open Questions

None. The dev role got Converse and `Retrieve` on 2026-12-02.

## Related Research

- `docs/agent-frameworks.md`: comparison tables, credentials, guest data, cost and the Eval log this spike extends.
- `docs/observability.md`: lgtm and Alloy setup.
- `docs/plans/2026-11-22-per-backend-cost-attribution.md`: how the token rule was built, and the Bedrock notes.

## Grilling log

- Q1 (Bedrock route), Option B (`ChatBedrockConverse`) as the main path for native Bedrock Guardrails, with Option A as the fallback; first decided as Option A, changed the same day, 2026-12-01
- Q2 (RAG shape), both a tool and a node behind a flag, 2026-12-01
- Q3 (Pod credentials), try both with the API key first; the key must be short-lived and named for the LangGraph spike, 2026-12-01
- Q4 (Eval suite), Promptfoo deferred to a later ticket, 2026-12-01
- Q5 (Internal articles), answered from DEV-1806: `visibility` metadata, `public` or `internal`, 2026-12-01
- Q6 (Key type), Bedrock short-term key (12h max), named through the secret and env key, 2026-12-01
- Q7 (RAG check), a small script over `questions.jsonl` for each flag setting, 2026-12-01
- Q8 (Doc in git), commit this doc on the DEV-1812 branch, 2026-12-01

## Revision Log

- 2026-12-01: Switched the main path from Option A to Option B, because we expect Bedrock Guardrails on every call.
- 2026-12-02: Brought up to date with the plan and live runs: IAM granted, Phoenix deferred, credentials through a script not fnox, the egress design, the KB's real metadata and guest filter, the question set in the repo, and the usage span as the cache-token source.
- 2026-12-02: Observability tried live after main's trace fan-out merged: OpenInference's LangChain instrumentation, one LLM span per call, and text following the content setting.
