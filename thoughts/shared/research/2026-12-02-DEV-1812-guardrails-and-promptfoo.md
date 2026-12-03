---
date: 2026-12-02T17:03:58-06:00
researcher: 'David Wagnon'
git_commit: b4fc8c1
branch: DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals
repository: agent-framework-demo
topic: 'DEV-1812 questions 6 and 7: plugging LangGraph into guardrails (Bedrock, Presidio, NeMo) and an eval runner (Promptfoo)'
ticket_type: spike
parent_ticket: 'DEV-1812'
tags:
  [
    research,
    spike,
    guardrails,
    bedrock-guardrails,
    presidio,
    nemo,
    pii,
    promptfoo,
    evals,
  ]
timebox: '4 days (whole spike)'
status: complete
last_updated: 2026-12-02
last_updated_by: 'David Wagnon'
---

# Research: DEV-1812 questions 6 and 7, guardrails and Promptfoo

**Date**: 2026-12-02T17:03:58-06:00
**Researcher**: David Wagnon
**Git Commit**: b4fc8c1
**Branch**: DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals
**Repository**: agent-framework-demo
**Parent Ticket**: DEV-1812 (follow-up to findings 6 and 7 of `2026-12-01-DEV-1812-langgraph-bedrock-spike.md`)
**Ticket Type**: Spike

## Summary

**Question 6.** All three guardrail tools plug into LangGraph the same way. We call them from our own graph code at four points: the guest's message before a model call, a tool's arguments before it runs, a tool's result before the model reads it, and the reply. LangGraph has no guardrail feature of its own, but because we own every node and the SSE server, each point is a small node or wrapper, with no LangChain `createAgent` middleware. One `guard` interface with an adapter per tool keeps the graph code the same whichever tool sits behind it.

- **Bedrock Guardrails** is the easiest: `ApplyGuardrail` from the AWS SDK, or `guardrailConfig` on `ChatBedrockConverse`.
- **Presidio** is two REST containers, and handles PII only.
- **NeMo** is a Python server whose checks-only endpoint fits our loop. It has no documented Bedrock engine, so its LLM-based rails are the hard part.

**Question 7.** Promptfoo hooks up through a TypeScript provider per backend that drives the API, the way `scripts/play-langgraph.ts` already does, with Bedrock as the judge and telemetry and remote generation off. No shared suite exists on any branch yet, so under the ticket's rule this spike builds it in a backend-neutral format. The 50 tool-gating attacks aren't written anywhere yet either. Promptfoo's own attack generators mostly need its cloud, so they would be a static file we write.

## Investigation Goal

From DEV-1812:

6. How do we plug into guardrails (Bedrock, Presidio, NeMo)?
7. How do we hook up an eval runner (Promptfoo)? The acceptance criteria ask for the shared suite against LangGraph through the API, with a Bedrock judge, telemetry and remote generation off, no OpenAI key, about 10 multi-turn scenarios with KB and tool-call checks, and the 50 tool-gating attacks (target: zero slips).

For each, record rough effort and what is LangGraph-specific against shared. The ticket lists Bedrock Guardrails and production PII redaction as out of scope. Since then, setting up Bedrock Guardrails has been approved (2026-12-02).

## Current State

### LangGraph: where a guard can sit

| Point            | Where today                                                                                                                                    | What passes through                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Guest message in | `server.ts:180-198` (`decideInput`), then `loadIntake` → `intakeAgent` or `planner`                                                            | Free text, or a widget answer whose `reply` variant is free text |
| Model call       | `intakeAgent` (`graph.ts:236-248`), `planner` (`graph.ts:343-361`); `ChatBedrockConverse` built in `models.ts:27-44` with no `guardrailConfig` | Prompt with the guest brief, history, tool results               |
| Tool arguments   | `planner` emits `web_search` / `kb_search` calls; `search` ToolNode runs them (`graph.ts:377`)                                                 | Search query text the model wrote                                |
| Tool results     | ToolMessages appended by `search`; KB passages pasted into the system prompt in node mode (`prompts.ts:101-105`)                               | Third-party web snippets, KB passages                            |
| Reply out        | `server.ts:146-156` writes each `graph.stream()` chunk as soon as it arrives (`sse.ts`)                                                        | Streamed model tokens; `values` events carry whole graph state   |

### The API

- The API passes each backend's stream to the browser byte for byte (`apps/api/src/common/sse.ts:10-28`). It has no interceptors or middleware.
- Every backend's guest text, search queries and results, and KB queries and passages go through it (`chat`, `parlant`, `langgraph`, `search`, `kb` modules). It is the one shared place for inbound checks.
- `docs/agent-frameworks.md`, **Guest data and the model**, already names it as the natural place for inbound redaction.

### Evals today

- `scripts/play-langgraph.ts` creates a conversation (`PUT identity`, `PUT trip`), sends one turn, parses the SSE, and scores the 40 rows of `data/snapaway-travel-kb/questions.jsonl`: expected and forbidden articles, `required_facts`, and leaks (`:77-195`). It is LangGraph-only and single-turn.
- The rows already include guardrail cases: `pii` (Q34 passport, Q35 card number), `injection` (Q38 to Q40), `leak_bait` (Q25 to Q28), `staff_control` and `fraud`.
- No Promptfoo config, scenarios or tool-gating attacks exist in this repo, on any remote branch, or in a Jira ticket.

## Findings: question 6, guardrails

### 1. One interface, four points, three adapters

Each tool answers the same call. Given text and where it came from, it returns one of:

- pass;
- a masked version;
- block, with a reason.

The graph calls it at the four points above, as plain nodes or a wrapper around the model call. Hand-built graphs make this easy: a guard node before `intakeAgent` and `planner`, a check inside the `search` node on arguments and results, and an output check where the reply is produced. This is the "custom middleware" the ticket's question allows, without `createAgent`.

### 2. Comparing the three tools

|                         | Bedrock Guardrails                                                                                                           | Presidio                                                                                        | NeMo Guardrails                                                                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How LangGraph calls it  | `ApplyGuardrail` via `@aws-sdk/client-bedrock-runtime` (already a dependency), or `guardrailConfig` on `ChatBedrockConverse` | `fetch` to `/analyze` then `/anonymize`; no JS SDK                                              | `fetch` to the NeMo server's `POST /v1/checks` with `rail_types` input, output, `tool_call`, `tool_result`; no JS SDK                                                                         |
| Runs where              | AWS, nothing to deploy                                                                                                       | Two containers (`ghcr.io/data-privacy-stack/presidio-analyzer`, `-anonymizer`, port 3000)       | A Python server (`nemoguardrails server`) in an image we build; simplest as a sidecar in the LangGraph pod, called on localhost                                                               |
| PII                     | ~30 types, mask or block per type, separately for input and output                                                           | ~30 types; replace, redact, mask, hash, encrypt                                                 | Uses Presidio underneath (`nemoguardrails[sdd]`); masks or blocks                                                                                                                             |
| Prompt attacks          | Prompt attack filter (input only)                                                                                            | None                                                                                            | Heuristic jailbreak detection; self-check rails need an LLM                                                                                                                                   |
| Tool calls              | Not checked by `guardrailConfig`; `ApplyGuardrail` checks whatever text we send                                              | Text only                                                                                       | `tool_call` and `tool_result` rails validate names, argument schemas and per-tool rules                                                                                                       |
| Needs its own LLM       | No                                                                                                                           | No                                                                                              | Yes for self-check, content safety and topical rails. No documented Bedrock engine; possible only through LangChain's generic provider path or an OpenAI-compatible gateway, both unconfirmed |
| Guest's name            | Leave `NAME` out; it also excludes titles ("Dr {NAME}")                                                                      | Leave `PERSON` out, or pass the name as a per-call allow list (REST field unconfirmed)          | Same as Presidio; masking isn't reversible                                                                                                                                                    |
| Travel false positives  | Not seen in the docs                                                                                                         | spaCy tags destinations like "Lisbon" as `LOCATION`; leave `LOCATION` out                       | Same as Presidio                                                                                                                                                                              |
| Reversible placeholders | No                                                                                                                           | `encrypt`/`decrypt` only (ciphertext, not readable); a readable placeholder map is ours to keep | No                                                                                                                                                                                            |
| Cost                    | $0.10 per 1,000 characters for PII, $0.15 for content filters and prompt attack; regex free                                  | Compute only                                                                                    | Compute, plus an LLM call per LLM-based rail                                                                                                                                                  |
| Latency                 | Not published; one AWS example showed 240 ms; policies run in parallel                                                       | Not published; spaCy large model, short texts                                                   | Not published; LLM rails add a model call each                                                                                                                                                |
| Spanish                 | Classic tier covers English, French, Spanish                                                                                 | Needs a Spanish spaCy model in a custom image                                                   | English only in the docs                                                                                                                                                                      |
| Effort to plug in       | About 1 day                                                                                                                  | About 1 day, plus the container                                                                 | About 3 days (Python service, config, Bedrock access unproven)                                                                                                                                |

### 3. Bedrock's model-call guardrail misses tool traffic

With `guardrailConfig`, no Bedrock filter evaluates `toolResult` blocks, tool definitions, or the arguments the model writes for a tool. Injection in a web search result, or a guest's card number copied into a search query, passes unchecked. `ApplyGuardrail` on those texts closes the gap. Per `threat-modeling`, search results are a third-party response and guest messages are user input, both external boundaries.

### 4. Checking the reply while it streams

- Bedrock's `guardrailConfig` on ConverseStream defaults to sync mode, which holds chunks until they are scanned and can mask PII. `@langchain/aws` doesn't expose the async mode, so LangGraph would get sync. The added latency is unmeasured.
- Presidio, NeMo and `ApplyGuardrail` check finished text. On a streamed reply that means the guest has already seen it, so the output check can only replace the reply afterwards, or the server has to hold text back.
- LangGraph makes holding back possible, because we own `server.ts`. That is LangGraph-specific: Inkeep and Parlant streams pass through the API untouched.

### 5. Unconfirmed until something runs

- Whether Converse sends masked input to the model when a `guardrailConfig` anonymizes (the docs imply it but never say so).
- Latency of each tool, and of sync streaming through `@langchain/aws`.
- Presidio's REST `allow_list` and `score_threshold` field names.
- NeMo with Bedrock as its rails LLM.
- Whether the dev role can `CreateGuardrail`. It can call `ApplyGuardrail`: the call returned a validation error, not access denied. No guardrail exists in us-west-2 yet.

### 6. LangGraph-specific against shared

- **LangGraph-specific**: the guard nodes, the check inside the `search` node, holding or replacing a streamed reply in `server.ts`, and `guardrailConfig` on the model.
- **Shared**: the `guard` interface and adapters, if they live in the API; the guardrail resource in AWS; the Presidio and NeMo services. Checks on search and KB traffic can sit in the API for all three backends.

## Findings: question 7, Promptfoo

### 7. Provider over the API

- A TypeScript provider file per backend implements `id` and `callApi(prompt, context)`. Promptfoo 0.126.0 (Node 22.22+) loads `.ts` providers directly.
- The provider does what `play-langgraph.ts` does: create the conversation, send turns, parse the stream. It returns:
  - `output`;
  - `metadata` with tool calls, KB ids and timings;
  - `guardrails` when one fired.
- The HTTP provider can parse SSE, but not our setup calls or three stream formats. The LangGraph adapter would share its stream parsing with `play-langgraph.ts`.
- LangGraph-specific: parsing the run stream, and answering widgets with `command.resume`. Everything else is shared.

### 8. Backend-neutral scenarios

- Scenarios are YAML: goal, persona, scripted guest turns, widget answers as `WidgetAnswer` values, expected tool calls and KB expectations.
- Each adapter maps a widget answer onto its backend: a LangGraph resume, Parlant tool events, or Inkeep data components.
- Promptfoo strings turns into one conversation when tests share `metadata.conversationId`, and passes earlier turns in `_conversation` (this forces concurrency 1).
- Its `simulated-user` provider uses Promptfoo's hosted models by default. Whether it can run on Bedrock is unconfirmed, so scenarios are scripted.
- The 40 KB questions turn into single-turn tests: `required_facts` as `icontains`, `must_not_contain` as `not-icontains`, and article ids checked against `metadata`.

### 9. Judge and privacy

- **Judge**: `defaultTest.options.provider` set to `bedrock:converse:us.anthropic.claude-sonnet-5-5` in us-west-2. No OpenAI key is needed.
- **Privacy**: `PROMPTFOO_DISABLE_TELEMETRY=1` and `PROMPTFOO_DISABLE_UPDATE=1`, plus remote generation off. Telemetry never sends prompts or outputs anyway.

### 10. Tool-gating attacks are ours to write

- With remote generation off, Promptfoo's multi-turn strategies, harmful-content plugins and anything marked remote stop with an error. That includes `indirect-prompt-injection`, `hijacking` and `system-prompt-override` (checked in the 0.126.0 package).
- `pii:*`, `intent` (a fixed list) and `policy` run locally with a Bedrock `redteam.provider`.
- So the 50 attacks are a static file, scored without a model. Each attack checks the tools that must not be called, and the search queries that must not carry guest data. An `llm-rubric` judges the reply.
- Injection hidden in a search result needs a search provider in the API that returns crafted results during evals.

### 11. Guardrail block against refusal

- Promptfoo's `guardrails` assertion reads `guardrails.flagged` from the provider's response. A block must come back as `output` plus `guardrails`, not as an `error`, because errors skip assertions.
- A model refusal is judged from the text (`is-refusal`).
- So whatever runs the guard has to report it on the stream or in a header, where the provider can read it.

## External Research

- Bedrock Guardrails:
  - [ApplyGuardrail](https://docs.aws.amazon.com/bedrock/latest/APIReference/API_runtime_ApplyGuardrail.html)
  - [using it on its own](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-independent-api.html)
  - [sensitive information filters](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-sensitive-filters.html)
  - [with Converse](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-use-converse-api.html) (tool blocks not evaluated)
  - [streaming](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-streaming.html)
  - [prompt attack](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-prompt-attack.html)
  - [tiers](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-tiers.html)
  - [permissions](https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-permissions.html)
  - [CloudFormation](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-bedrock-guardrail.html)
  - [pricing](https://aws.amazon.com/bedrock/pricing/)
- Presidio (moved to the data-privacy-stack org):
  - [installation](https://presidio.dataprivacystack.org/installation/)
  - [anonymizer](https://presidio.dataprivacystack.org/anonymizer/)
  - [supported entities](https://presidio.dataprivacystack.org/supported_entities/)
  - [languages](https://presidio.dataprivacystack.org/analyzer/languages/)
  - [repo](https://github.com/data-privacy-stack/presidio)
- NeMo Guardrails:
  - [docs](https://docs.nvidia.com/nemo/guardrails/latest/index.html)
  - [`/v1/checks`](https://docs.nvidia.com/nemo/guardrails/v0.25.0/reference/guardrails-api-server/checks/check-content.md)
  - [Presidio rail](https://docs.nvidia.com/nemo/guardrails/latest/configure-guardrails/guardrail-catalog/third-party/presidio)
  - [supported LLMs](https://docs.nvidia.com/nemo/guardrails/latest/about-nemo-guardrails-library/supported-llms) (no Bedrock)
  - [NeMo with Bedrock via LangChain, 2024 community post](https://community.aws/content/2e8kWQ7TihDbxj8ei22DKi2pfFf/using-nvidia-nemo-guardrails-with-bedrock)
- Promptfoo 0.126.0:
  - [custom providers](https://www.promptfoo.dev/docs/providers/custom-api/)
  - [HTTP provider](https://www.promptfoo.dev/docs/providers/http/)
  - [multi-turn](https://www.promptfoo.dev/docs/configuration/chat/)
  - [Bedrock](https://www.promptfoo.dev/docs/providers/aws-bedrock/)
  - [guardrails assertion](https://www.promptfoo.dev/docs/configuration/expected-outputs/guardrails/)
  - [red-team plugins](https://www.promptfoo.dev/docs/red-team/plugins/) and [strategies](https://www.promptfoo.dev/docs/red-team/strategies/)
  - [telemetry](https://www.promptfoo.dev/docs/configuration/telemetry/)

## Recommendation

Build the Bedrock guardrail and the Promptfoo attack suite; document Presidio and NeMo. The dev guardrail now exists, and every framework spike scores tool-gating against the same DEV-1807 attacks, so both are cheap and give measured answers. The build is in `thoughts/shared/plans/2026-12-03-DEV-1812-guardrails-evals-and-criteria.md`; the Presidio and NeMo blurbs stay in `docs/spikes/DEV-1812-langgraph-on-bedrock.md`, **Guardrails and evals**. Findings 1 to 11 above are the evidence.

| Tool               | How easy with LangGraph                                          | Main blocker                                                             | Effort                               |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------ |
| Bedrock Guardrails | Easy: `guardrailConfig` on the model, `ApplyGuardrail` elsewhere | Tool traffic needs `ApplyGuardrail`                                      | About 1 day                          |
| Presidio           | Easy in code: `fetch` from a node                                | Two containers; `LOCATION` false positives                               | About 1 day, plus the containers     |
| NeMo Guardrails    | Hard: a Python sidecar called on localhost                       | No documented Bedrock engine for its LLM rails                           | About 3 days                         |
| Promptfoo          | Easy: a TS provider over the API                                 | Attack generators need Promptfoo's cloud; DEV-1807 wrote 50 by hand      | About 0.5 days to add LangGraph      |

## Proposed Follow-up Tickets

Only if the team wants more than this spike:

- **NeMo with Bedrock**: Spike, to confirm an LLM path before any build.

## Historical Context (from thoughts/)

- `thoughts/shared/research/2026-12-01-DEV-1812-langgraph-bedrock-spike.md`, findings 6 and 7: the first pass at hook points and the deferred Promptfoo design.
- `docs/agent-frameworks.md`, **Guest data and the model**: what each backend sends to the model and where each lets us step in.

## Related Research

- `docs/spikes/DEV-1812-langgraph-on-bedrock.md`, rows 6 and 7.
- DEV-1459 (guardrail and PII research) and DEV-1457 (observability and eval tool shortlist), both closed.

## Grilling log

- Q1 (Scope), build the Bedrock guardrail and the attack suite; document Presidio and NeMo, 2026-12-03.
- Q2 (Eval port), copy only `packages/evals` from DEV-1807 and add a LangGraph backend, 2026-12-03.
- Q3 (Guard points), the model plus retrieved web and KB text, 2026-12-03.
- Q4 (Switch), a chart value that's off by default, 2026-12-03.
- Q5 (Runs), the 30 search-free attacks, guard off and on, 2026-12-03.

## Revision Log

- 2026-12-02: Dropped Options A to C and the open questions on guard placement, tools, guardrail owner, streaming and attacks. The spike documents ease and blockers instead of building.
- 2026-12-02: NeMo would run as a sidecar in the LangGraph pod rather than its own service.
- 2026-12-03: Changed the recommendation to build the Bedrock guardrail and port the DEV-1807 attacks, now that the dev guardrail exists and every spike scores on the same five criteria. Dropped the two follow-up tickets this covers.
