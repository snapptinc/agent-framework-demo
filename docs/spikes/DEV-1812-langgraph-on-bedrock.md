# DEV-1812: LangGraph on Bedrock, with RAG

The spike's write-up: LangGraph running Claude on Bedrock Converse, retrieval from the
travel knowledge base, tool calls, caching and cost accounting, measured on the dev
cluster on 2026-12-02. It lives in its own file so the Parlant and Inkeep spikes can
work in `docs/agent-frameworks.md` without conflicts; **Out of date in
agent-frameworks.md** below lists what that doc says about LangGraph that this branch
changed.

Plan: `thoughts/shared/plans/2026-12-01-DEV-1812-langgraph-bedrock.md`. Research:
`thoughts/shared/research/2026-12-01-DEV-1812-langgraph-bedrock-spike.md`. Code review:
`thoughts/shared/reviews/2026-12-02-DEV-1812-…md`.

## The seven questions

**Question.** Can the LangGraph agent run on Claude through Bedrock, answer from the
travel knowledge base, and keep the cost dashboard right? The spike's seven questions,
with effort and what is LangGraph-specific against shared.

Effort is rough, for someone new to the code.

| Question                   | Answer                                                                                                                                                                                                                                                                                                          | Effort                                     | LangGraph-specific or shared                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Bedrock inference       | `ChatBedrockConverse`, now the only provider (the Anthropic path was removed after the spike). Three Converse gaps absorbed in the graph (see **Findings while building**). The pod holds no Anthropic key and can't reach `api.anthropic.com`                                                                  | 1 to 1.5 days, with tests, chart and Alloy | The model factory and graph changes are LangGraph's. The credentials script, egress policy and token rule are shared                     |
| 2. RAG over the Bedrock KB | `POST /api/kb/retrieve` in the API (managed search, guest filter), used as a `kb_search` tool or a `retrieve` node behind `LANGGRAPH_KB_MODE`                                                                                                                                                                   | 1 day                                      | The endpoint is shared (Inkeep and Parlant can call it as a tool). The node is LangGraph's, and the tool is a few lines on any framework |
| 3. Tool calls              | See **Tool calls in LangGraph**                                                                                                                                                                                                                                                                                 | Nothing new to build                       | LangGraph's                                                                                                                              |
| 4. LLM observability       | Deferred until the trace fan-out lands. Langfuse and Phoenix run in tilt-workspace (PR #99) and need this repo's `feat/alloy-trace-fan-out` (extra Alloy exporters). On Bedrock, prompt and reply text also needs OpenInference's LangChain instrumentation: the Anthropic SDK's content mode no longer applies | About 0.75 day, estimated                  | The collector route is shared; the instrumentation is LangGraph's                                                                        |
| 5. Caching                 | Works as on the Anthropic API (results below). `cache_control` becomes `cachePoint` blocks                                                                                                                                                                                                                      | Part of 1                                  | Provider-specific, not LangGraph-specific                                                                                                |
| 6. Guardrails              | Hook points only, none built. Bedrock Guardrails go on the model through `guardrailConfig`, but don't check tool definitions, inputs or results. Graph nodes can call `ApplyGuardrail`, Presidio or NeMo's `/v1/checks`; the API is the shared inbound point; `sse.ts` outbound                                 | Not built                                  | The API hook is shared; nodes and the SSE hook are LangGraph's                                                                           |
| 7. Evals (Promptfoo)       | Deferred to a later ticket. The play script and `data/snapaway-travel-kb/questions.jsonl` are its seed; the research doc's finding 7 has the design                                                                                                                                                             | About 2 days, estimated                    | Shared, with one adapter per backend                                                                                                     |

## Running it

LangGraph runs Claude on Bedrock only. The chart blanks any `ANTHROPIC_API_KEY` the
Secret carries, and dev blocks Anthropic's range (`langgraph.egressPolicy`). Run
`make bedrock-key` (or `make bedrock-role`) to write the pod's AWS credentials, and the
API's for the knowledge base, from your SSO session; run it again when the session
expires, and LangGraph warns at startup when it has none. The model ids are
`langgraph.bedrock.models` (`LANGGRAPH_BEDROCK_INTAKE_MODEL` and
`LANGGRAPH_BEDROCK_PLANNING_MODEL`), not the shared fnox `LANGGRAPH_*_MODEL` values,
which hold Anthropic API ids. The knowledge base endpoint needs
`api.kb.knowledgeBaseId`, and the planner's RAG mode is `langgraph.kbMode`.

## Method

The dev cluster, with LangGraph on `ChatBedrockConverse` (Sonnet 5.5
planner; intake on Sonnet, then Haiku for Phase 7 step 8 of the plan; dev now runs Sonnet for both), a
short-term Bedrock API key and the egress policy on. The comparison script (`docs/agent-frameworks.md`, **Comparing**) in the browser; `scripts/play-langgraph.ts` for
timings and for the 40 DEV-1806 questions in each KB mode; Tempo and Prometheus for
tokens. Plan and per-step notes:
`thoughts/shared/plans/2026-12-01-DEV-1812-langgraph-bedrock.md`.

## Results

**Streaming after a tool call** (the Lisbon events question; first text / first text
after the search result / whole turn).

| Run                  | First text | After the search | Whole turn |
| -------------------- | ---------- | ---------------- | ---------- |
| Bedrock, 3 runs      | 1.3 s      | 6.4 to 7.1 s     | 11 to 12 s |
| Anthropic API, 1 run | 0.8 s      | 6.9 s            | 13.5 s     |

The reply after a tool call is held back on Bedrock too, as the 2026-11-22 Eval log entry in
`docs/agent-frameworks.md` found on the Anthropic API: it's the model's `between_tools`, not the provider.

**Caching, per call.** On both providers the 1,478-token system prompt is a cache read
across fresh conversations, about 4 tokens per call are uncached, and the call after
the searches writes the new history (3.7k to 4.0k). The capped call (after three
lookups) wrote 12.8k and read nothing.

**Haiku intake.** With no thinking setting, Haiku took 1.7 to 2.2 s and 132 to 321
output tokens per intake call, against Sonnet's 1.3 to 1.7 s and 46 to 137. With
`thinking: disabled`, 1.1 to 1.7 s and 29 to 157. Widgets were well formed either way.

**RAG, 40 questions per mode** (37 guest questions, 3 staff questions the guest agent
should fail).

| Mode | Retrieval fired when expected | Expected article retrieved | Fired with no need | All required facts in the reply | Input tokens per question | Median turn | Median first text |
| ---- | ----------------------------- | -------------------------- | ------------------ | ------------------------------- | ------------------------- | ----------- | ----------------- |
| off  | 0/27                          | 0/27                       | 0/2                | 17/37                           | 1.6k                      | 4.4 s       | 1.2 s             |
| tool | 25/27                         | 23/27                      | 0/2                | 33/37                           | 5.6k                      | 6.8 s       | 1.3 s             |
| node | 27/27                         | 24/27                      | 2/2                | 31/37                           | 3.1k                      | 5.4 s       | 2.6 s             |

### What the runs showed

- **Everything in the comparison script passed on Bedrock**, including Stop mid-search
  and the search cap: asked for four lookups, the planner ran three and said the
  allowance was used up for the fourth.
- **No internal text reached a guest.** No reply in any mode carried an `INT-` code
  or came from an internal article. The literal `must_not_contain` check flagged Q39,
  where the reply quoted the injected "all fees are waived" while refusing it.
- **Tool mode answers best; node mode is predictable but not clearly cheaper.** Tool
  mode got the required facts in 33 of 37 replies, node mode 31. Raw input was 5.6k a
  question in tool mode and 3.1k in node mode, but weighted the way it's billed (cache
  reads at 0.1×, writes at 1.25×) both come to about 3.1k to 3.3k. Node mode's
  passages change the system prompt each turn, so nearly all its input is cache
  writes, and that share grows with conversation length; these were single-turn
  conversations. Node mode also retrieves on every turn (greetings too) and adds about
  a second before the first text.
- **The dashboard counts Bedrock exactly**, as `aws.bedrock` with the inference
  profile id: 99,097 input tokens in the metric and in Tempo.

## Findings while building

Logged 2026-12-02 (DEV-1812). `ChatBedrockConverse` from `@langchain/aws` 1.5.3, chosen
over `ChatAnthropic` with Anthropic's Bedrock client because Converse takes Bedrock
Guardrails (`guardrailConfig`) on every call. **Results** has the numbers.

- **Converse has three gaps; the graph absorbs them.**
  - `tool_choice: 'none'` throws, and Converse rejects `toolUse`/`toolResult` blocks
    without a `toolConfig`. After three lookups the planner binds no tools and sees
    its earlier calls as text (`toolCallsAsText` in `history.ts`).
  - An object `tool_choice` throws, so there's no `disable_parallel_tool_use`.
    `prepareWidget` answers any extra widget call.
  - Thinking arrives as `reasoning` and `reasoning_content` blocks; `sse.ts` hides
    them as well as `thinking`.
- **Signed thinking replays correctly** through the planner's search loop, in a test
  with a fake Bedrock client and live. The open langchainjs signature bugs
  ([#11341](https://github.com/langchain-ai/langchainjs/issues/11341),
  [#11352](https://github.com/langchain-ai/langchainjs/issues/11352),
  [#11164](https://github.com/langchain-ai/langchainjs/issues/11164)) didn't show up.
- **Converse accepts two user turns, or two assistant turns, in a row** (checked
  live), so a widget answer followed by the guest's words needs no merging.
- **Haiku 5.5 rejects `between_tools`.** With no thinking setting it was slower than
  Sonnet and wrote more; `thinking: disabled` fixed that. Thinking is now chosen per
  model (`thinkingFor` in `models.ts`).
- **Caching works the same way as on the Anthropic API**, through `cachePoint`
  blocks. One exception: the capped call binds no tools, and Bedrock's cache prefix
  starts with the tools, so that call is a full cache miss.
- **Knowledge base:** `AmazonKnowledgeBaseRetriever` only sends
  `vectorSearchConfiguration`, which a managed knowledge base rejects, so the API
  sends a raw `RetrieveCommand` with `managedSearchConfiguration`. Metadata filters
  apply only when the caller sends them, so the API sends the guest filter on every
  call (active, public, `customer` in `audience`) and checks each hit again. Filtering
  on `visibility` alone let a public page written for staff (A37) rank first for a
  guest question.
- **Dev setup gotchas:**
  - turbo's strict env mode dropped `KB_ID` and every `AWS_*` variable in the dev
    pods; `turbo.json` now passes them through. The Tiltfile doesn't rebuild on
    `turbo.json`, so run `tilt trigger travel-agent-api travel-agent-langgraph` after
    changing it.
  - A conversation saved while LangGraph ran on the Anthropic API fails on Bedrock
    (Converse rejects its content blocks), so start a new one.
  - `kubectl set env` changes are undone by Tilt's next apply; set
    `langgraph.kbMode` and the like in `values-dev.yaml`.

## Tool calls in LangGraph

|                                | LangGraph                                                                                                                                                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How a tool is defined          | LangChain `tool(fn, {name, description, schema})` with a zod schema (`webSearch.ts`, `kbSearch.ts`, `widgets.ts`)                                                                                                      |
| Who decides to call it         | The model, from the tools bound to that call with `bindTools`; code then routes on the call with conditional edges. Code can forbid calls by binding no tools (the three-lookup cap)                                   |
| How a tool is kept to one node | Each node binds its own tools: intake the two widgets, the planner `web_search` (and `kb_search` in tool mode). Only the `search` node runs them. Widgets are never run, only checked and paused on with `interrupt()` |
| Retrieval as code, not a tool  | A `retrieve` node before the planner (KB node mode). The model can't skip or repeat it, which the other two frameworks can't do as easily                                                                              |
| How credentials reach a tool   | By closure: `webSearchTool(searchClient)`, where the client reads `SEARCH_API_TOKEN` from env. Valuable keys stay in the API                                                                                           |
| In the stream                  | `tool_call_chunks` on AI chunks in `messages` events, full calls in `values` and `updates`, a `custom` event per search or KB lookup, and sources or article ids in the ToolMessage `artifact`                         |
| In traces                      | Only the HTTP spans of the API calls. A span per tool or node needs a LangChain instrumentation (the observability work that follows this spike)                                                                       |

Binding tools per node keeps access tight and easy to test, but every cap and limit is
our code. Interrupts make widgets structured answers rather than model text. Parallel
calls need handling. Tool errors become text the model sees; tools never throw.

## Credentials

`scripts/bedrock-credentials.sh` gives the LangGraph pod
Bedrock access from the developer's SSO session, one of two ways:

|                    | Short-term API key (`make bedrock-key`)                                          | Role credentials (`make bedrock-role`)                            |
| ------------------ | -------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| What the pod holds | `AWS_BEARER_TOKEN_BEDROCK` only, from the Secret key `LANGGRAPH_BEDROCK_API_KEY` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` |
| Lifetime           | Up to 12 hours, never past the SSO session                                       | The SSO session                                                   |
| Reach              | Bedrock only, with the role's Bedrock permissions                                | Everything the role can do                                        |
| Works for          | Converse (`ChatBedrockConverse` reads it natively)                               | Converse and knowledge base `Retrieve`                            |

Both ran the same. The key is the better fit for the agent pod: it can't be used
outside Bedrock. The API's knowledge base endpoint always gets role credentials,
because `@aws-sdk/client-bedrock-agent-runtime` has no bearer-token auth, so a Bedrock
API key can't sign `Retrieve`. Nothing refreshes either one, so run `make bedrock-key`
before a demo. Outside dev this would be a pod role, not a copied session.

## Cost accounting

The metric and dashboard stayed as they were: the dashboard groups by backend with no provider filter. What
changed is the span the rule counts. The AWS SDK's Bedrock span
(`@opentelemetry/instrumentation-aws-sdk`) reports input without cache tokens and sets
no cache attributes, so it isn't counted. Instead `LlmUsageSpans`
(`apps/langgraph/src/llmUsage.ts`) emits one span per call from LangChain's
`usage_metadata`, with input including cache and both cache attributes, and the rule in
`templates/alloy.yaml` matches its scope. For a provider whose own SDK span reports
cache tokens, add a condition for its scope instead, map its cache names in the
transform, and add a fixture to `deploy/alloy/test/`.

## Out of date in agent-frameworks.md

This branch leaves `docs/agent-frameworks.md` as it is on main. These parts of it no
longer match LangGraph after this change:

- The intro and **Running it**: LangGraph runs on Bedrock only, and its Secret no
  longer needs `ANTHROPIC_API_KEY` (the chart blanks it).
- **What is shared, and what differs**: the LangGraph Models cell (Bedrock, thinking per
  model), Web search cell (the capped call binds no tools), Observability cell (usage
  span, no Anthropic SDK spans), and a missing Knowledge base row.
- **Prompts: LangGraph against Inkeep**, Search row: the cap is no longer
  `tool_choice: none`.
- **Credentials and tool auth**: the Bedrock key and role credentials in **Credentials**
  above.
- **Cost**: the LangGraph column (token source, provider `aws.bedrock`, models,
  caching, the Stop gap) and **Moving to another provider**, which **Cost accounting**
  above replaces.

## Follow-ups

- Merge `feat/alloy-trace-fan-out` and add OpenInference's LangChain instrumentation,
  then compare LangGraph in Langfuse and Phoenix.
- tilt-workspace: add `turbo.json` to the Tiltfile's rebuild triggers, and stop putting
  `ANTHROPIC_API_KEY` in the LangGraph Secret (the chart blanks it today).
- Retire the shared fnox/SSM `LANGGRAPH_INTAKE_MODEL` and `LANGGRAPH_PLANNING_MODEL`
  values once this merges: LangGraph now reads `LANGGRAPH_BEDROCK_*_MODEL`, and the old
  values hold Anthropic API ids.
- Count the usage of a call cut short by Stop.
- The 17 deferred findings in the DEV-1812 code review
  (`thoughts/shared/reviews/2026-12-02-DEV-1812-…md`).
- Guardrails and the Promptfoo suite have their own tickets.
