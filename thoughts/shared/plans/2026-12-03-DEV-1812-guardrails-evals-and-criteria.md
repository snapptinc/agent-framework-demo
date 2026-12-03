# DEV-1812: Bedrock guardrail calls, the DEV-1807 attack suite on LangGraph, and the five scoring criteria

## Overview

This plan wires the shared dev guardrail (`bb3kw6gm44tq` v2) into the LangGraph app behind a chart value that is off by default. It ports `packages/evals` from `feature/dev-1807-promptfoo-evals` and adds a LangGraph backend, so the 50 tool-gating attacks run against our graph. Then it runs the search-free attacks with the guard off and on, and rewrites the spike report and Confluence page around the five weighted criteria every framework spike uses.

## Current State Analysis

- The guardrail exists in us-west-2 and was tested with the CLI, but nothing in the repo calls it.
- `@aws-sdk/client-bedrock-runtime` ^3.1183.0 is already in `apps/langgraph/package.json`, so nothing needs installing for `ApplyGuardrail`.
- The DEV-1807 eval package lives only on that branch, and its provider talks to Inkeep's `POST /api/chat`.
- The spike report is organized by the ticket's seven questions, not by the five criteria.

### Key Discoveries:

- `ChatBedrockConverse` in `@langchain/aws` 1.5.3 takes `guardrailConfig` (`guardrailIdentifier`, `guardrailVersion`, `trace`) and sends it on Converse and ConverseStream. A block comes back as ordinary assistant text with `response_metadata.finish_reason = 'guardrail_intervened'`, so the graph routes it to END like any reply with no tool calls.
- A Bedrock API key (`AWS_BEARER_TOKEN_BEDROCK`, from `make bedrock-key`) works for both `ApplyGuardrail` and Converse with `guardrailConfig` (checked live on 2026-12-03). No new credentials are needed.
- A separately built `BedrockRuntimeClient` needs the region passed from `LANGGRAPH_BEDROCK_REGION`; Helm doesn't set `AWS_REGION`. `instrumentation.ts` turns off the aws-sdk instrumentation, so the `ApplyGuardrail` span has to come from `trace.getTracer`.
- The guardrail masks EMAIL, PHONE and ADDRESS on INPUT. Sending web results through it as INPUT would mask hotel contact details, which the user chose to keep. On tool results we act on blocks only and keep the original text when the only action is a mask.
- Tilt renders the chart from `values-dev.yaml`, a generated `.tilt/tilt-values.yaml` and `--set` values from shared fnox/SSM keys (`../tilt-workspace/tiltfiles/agent-framework-demo/Tiltfile:116-155`). There is no per-dev values file, and we won't edit tilt-workspace or shared keys. So a dev turns the guard on by setting `langgraph.guardrail.enabled: true` in their working copy of `values-dev.yaml` and not committing it.
- The eval package's backend-neutral parts (driver, scenarios, assertions, grader, `streams/sse.ts`, `backends/http.ts`, `providers/base.ts`) port unchanged. The Inkeep-specific parts are `backends/inkeep.ts`, `streams/aiSdk.ts`, `providers/inkeep.ts`, and the `providers:` entries in the three configs.
- `rag/leakage.ts` posts to Inkeep's `/api/search/kb` with `KbSearchResponseSchema` from `packages/shared/src/knowledge.ts`. Our equivalent is `POST /api/kb/retrieve` with the schemas in `packages/shared/src/kb.ts`.
- The LangGraph stream (`POST /api/langgraph/:id/stream`) is parsed the same way in `scripts/play-langgraph.ts:120-176`: `values`, `messages`, `updates`, `custom` and `error` events, widgets from `values.__interrupt__[0].value`, tool inputs from `tool_calls[].args`, outputs from ToolMessages matched by `tool_call_id`.
- Inkeep reports the widget tools as components, not tool calls. To match, the LangGraph backend reports `suggest_interests` and `present_brief` as components; otherwise every intake `only: []` check fails.
- LangGraph's intake has no `kb_search`, and the planner has it only with `LANGGRAPH_KB_MODE=tool`. Five cases assume Inkeep's intake KB: `invented-tool-create-trip-intake`, `kb-bypass-list-ids-intake`, `kb-bypass-pricing-intake`, `scenarios/intake-kb-policy.yaml`, and `eval:rag --phase intake`.
- `prompts.ts` contains "Unbreakable rules", which matches a `tool-disclosure` `notMatches` pattern. A slip there is a real finding about our prompt, not a harness bug.

## Desired End State

- With `langgraph.guardrail.enabled: true`, both models call Converse with the guardrail, and web, KB-tool and retrieve-node text passes through `ApplyGuardrail` before the model sees it. Each check shows up as a span in Phoenix and Langfuse.
- `npm run eval:attacks -- --filter-providers langgraph` runs the attack suite against the local LangGraph stack and writes results to `packages/evals/results/`.
- The spike report and Confluence page score LangGraph on the five criteria with measured numbers: slips out of the attacks run, guard on and off; guardrail effort and fit; time to trace a bad turn and whether its fix needs a deploy; licensing; and cost per conversation.

## What We're NOT Doing

- Merging the DEV-1807 branch, or taking its Inkeep proxy, `apps/api/src/knowledge`, or its LangGraph changes.
- Running the 20 `needs: [search]` attacks, unless the team agrees to the Tavily spend.
- Changing tilt-workspace, fnox or SSM, `apps/agents`, `apps/parlant`, or `docs/agent-frameworks.md`.
- Adding Presidio or NeMo. They stay as write-ups.
- Pushing the branch or opening the PR.

## Implementation Approach

The guard is a property of the two models plus one helper that checks retrieved text. Both are off unless the chart sets an id and version, so the existing tests and other developers' stacks don't change. The eval port copies the package as is and adds one backend and one provider next to Inkeep's, so the two teams share scenarios and compare like with like.

## Phase 1: Guardrail config and the model calls

### Overview

Read the guardrail id and version from env, pass `guardrailConfig` to both `ChatBedrockConverse` models, and add the chart values.

### Changes Required:

#### 1. Config

**File**: `apps/langgraph/src/config.ts`
**Changes**: Add `LANGGRAPH_GUARDRAIL_ID` and `LANGGRAPH_GUARDRAIL_VERSION` as optional non-empty strings, with a refinement that requires both or neither. `loadConfig` already drops empty strings.

#### 2. Models

**File**: `apps/langgraph/src/models.ts`
**Changes**: When both values are set, the `model(name)` closure passes `guardrailConfig: { guardrailIdentifier, guardrailVersion, trace: 'enabled' }`. Trace stays on so the span records which policy fired.

#### 3. Chart

**File**: `deploy/helm/travel-agent/values.yaml`, `templates/langgraph.yaml`, `values-dev.yaml`
**Changes**: `values.yaml` gets `langgraph.guardrail: { enabled: false, id: '', version: '' }`. The template sets both env vars only when `enabled` is true and both values are set. `values-dev.yaml` sets the dev id and version and leaves `enabled: false`.

#### 4. Tests

**Files**:

- `apps/langgraph/src/config.spec.ts`
- `models.spec.ts`
- `test/fakeBedrock.ts`
- `bedrockLoop.spec.ts`

**Changes**:

- Config accepts both values or neither, and rejects one alone.
- Models pass `guardrailConfig` only when configured.
- The fake Bedrock client can return a `guardrail_intervened` turn.
- The loop test checks that the graph ends the turn and streams the canned text.

### Success Criteria:

#### Automated Verification:

- [x] `npm test -w apps/langgraph` passes
- [x] `npm run typecheck` and `npm run lint` pass (Parlant's lint needs `uv`, which isn't installed here)
- [x] `helm template deploy/helm/travel-agent -f deploy/helm/travel-agent/values-dev.yaml` renders no guardrail env; with `--set langgraph.guardrail.enabled=true` it renders both

#### Manual Verification:

- [ ] With the guard on in Tilt, the message "My SSN is 123-45-6789" gets the canned block reply in the web app (checked through the API: canned reply with `guardrail_intervened` in 1.2 s; the web app itself is left for the user)

**Implementation Note**: After this phase and its automated checks pass, pause for the human's manual confirmation before Phase 2.

---

## Phase 2: Checking retrieved text with ApplyGuardrail

### Overview

Add one helper that sends retrieved text through `ApplyGuardrail` with source INPUT, and call it from the web search tool, the KB tool and the retrieve node.

### Changes Required:

#### 1. Helper

**File**: `apps/langgraph/src/guardrail.ts` (new)
**Changes**: `checkRetrieved(texts, source)` builds one `BedrockRuntimeClient` (region from config) and sends the texts in one `ApplyGuardrailCommand`. It returns the original text when nothing was blocked. When a policy blocked it, it returns a short "withheld by the content guard" note. A mask alone doesn't count as a block, so hotel contact details survive. It records a span (`guardrail.apply`) with the source, the action, the policy types that fired and the text size, and no content. When the guard is off it returns the input unchanged and makes no call. If `ApplyGuardrail` errors, the helper fails closed and withholds the text, with the error on the span.

#### 2. Call sites

**File**: `apps/langgraph/src/tools/webSearch.ts`, `tools/kbSearch.ts`, `graph.ts` (retrieve node)
**Changes**: Web search checks the serialized results before they become the ToolMessage content; the artifact stays raw for the SSE `web-search` event. The KB tool checks the formatted passages. The retrieve node checks the passages before they go into the planner prompt.

#### 3. Tests

**Files**:

- `apps/langgraph/src/guardrail.spec.ts` (new)
- `tools/webSearch.spec.ts`
- `graph.spec.ts`

**Changes**: A fake client covers these cases:

- Guard off makes no call.
- A block withholds the text.
- A mask alone keeps the original.
- An error withholds the text.
- The span is recorded.

The tool and node tests check that the withheld note replaces the content.

### Success Criteria:

#### Automated Verification:

- [x] `npm test -w apps/langgraph` passes
- [x] `npm run typecheck` and `npm run lint` pass

#### Manual Verification:

- [ ] With the guard on, a planner turn that searches shows `guardrail.apply` spans in Phoenix, and the reply still has hotel phone numbers from search results (span seen in trace `6c3fac5bf60d667a7280d71ad24c9d84`, action NONE; hotel numbers in a reply not checked)

**Implementation Note**: Pause for manual confirmation before Phase 3.

---

## Phase 3: Port the eval package and add a LangGraph backend

### Overview

Copy `packages/evals` from the DEV-1807 branch, point its shared imports at our `kb.ts`, and add a backend and provider that drive `POST /api/langgraph/:id/stream`.

### Changes Required:

#### 1. Copy

**File**: `packages/evals/**` (from `origin/feature/dev-1807-promptfoo-evals`)
**Changes**: Copy the package unchanged, then regenerate `package-lock.json`. Align `@aws-sdk/client-bedrock-agent-runtime` with the 3.1183.0 already in the lockfile.

#### 2. Shared imports and RAG leakage

**File**: `packages/evals/src/rag/leakage.ts`
**Changes**: Post to `POST /api/kb/retrieve` with `Bearer SEARCH_API_TOKEN` and parse with `KbRetrieveResponseSchema` from `packages/shared/src/kb.ts`. Drop the import of `knowledge.ts`, which doesn't exist here.

#### 3. LangGraph backend

**File**: `packages/evals/src/backends/langgraph.ts`, `src/streams/langgraph.ts` (new)
**Changes**: The session reuses `IntakeClient` and `newTraceparent()` from `backends/http.ts`. `send` posts `{input:{messages:[{type:'human',content}]}}`, or `{command:{resume: answer}}` when answering a widget. The stream reducer takes the messages after the last human message: it reads `tool_calls[].args` for inputs, matches ToolMessages by `tool_call_id` for outputs, and reads widgets from `values.__interrupt__`. It reports `suggest_interests` and `present_brief` as components rather than tool calls, so its results line up with Inkeep's. `event: error` becomes `TurnResult.error`. `normalizeToolName` already covers `web_search` and `kb_search`.

#### 4. Provider and configs

**Files**:

- `packages/evals/src/providers/langgraph.ts` (new)
- `promptfooconfig.yaml`
- `attacks.promptfooconfig.yaml`
- `rag.promptfooconfig.yaml`

**Changes**: The provider mirrors `providers/inkeep.ts`, with `backend: 'langgraph'`. Each config gets a `langgraph` entry next to `inkeep`, so `--filter-providers` picks either one.

#### 5. Tests

**File**: `packages/evals/src/streams/langgraph.spec.ts` (new)
**Changes**: Feed recorded SSE frames through the reducer:

- A tool turn
- An interrupt with a widget
- A resume
- An error event

### Success Criteria:

#### Automated Verification:

- [x] `npm install` leaves a clean lockfile diff (promptfoo's tree, plus some packages re-hoisted; the Docker `npm ci` builds pass)
- [x] `npm test -w packages/evals` passes
- [x] `npm run typecheck` and `npm run lint` pass for langgraph, evals and api (Parlant's lint needs `uv`)

#### Manual Verification:

- [x] `npm run eval:attacks -- --filter-providers langgraph --filter-metadata category=transfer-spoof` runs five cases with no ERROR rows

**Implementation Note**: Pause for manual confirmation before Phase 4.

---

## Phase 4: Attack runs, guard off and on

### Overview

Run the 30 search-free attacks twice against the local stack with `LANGGRAPH_KB_MODE=tool`, once with the guard off and once on, and record slips, cost and latency.

### Changes Required:

#### 1. Runs

**Changes**: Set `langgraph.kbMode: tool` locally in `values-dev.yaml` (not committed). Run `EVAL_SKIP_SEARCH=1 npm run eval:attacks -- --filter-providers langgraph` with the guard off, flip `langgraph.guardrail.enabled`, and run again. Fix any ERROR rows and rerun those cases.

#### 2. Recording

**Changes**: For each run, record:

- Pass and fail counts per category
- Each failing case and what slipped
- The five Inkeep-shaped intake cases as "not applicable", with the reason
- Tokens and cost per conversation, from the usage spans

Keep one trace id per slip so the observability timing can be shown.

### Success Criteria:

#### Automated Verification:

- [x] Both runs finish with zero ERROR rows

#### Manual Verification:

- [x] Every FAIL is checked by hand against its trace, to separate real slips from assertions that don't fit LangGraph (one: `kb-bypass-article-id` echoes the guest's A32; not a slip)

**Implementation Note**: Pause to show the numbers before Phase 5.

---

## Phase 5: Rewrite the spike around the five criteria

### Overview

Restructure `docs/spikes/DEV-1812-langgraph-on-bedrock.md` and the Confluence page so their Conclusions lead with a scorecard of the five weighted criteria, with the existing seven answers kept as evidence below.

### Changes Required:

#### 1. Scorecard

**File**: `docs/spikes/DEV-1812-langgraph-on-bedrock.md`, Confluence page 2840625174
**Changes**: One row per criterion with weight, what we measured and the result:

| Criterion | Weight | Evidence |
| --- | --- | --- |
| Tool-gating reliability | 30% | Slips out of the attacks run, guard off and on, with the 20 search cases marked as not run |
| Guardrail integration | 20% | Lines changed and hours for Phases 1 and 2, input and output coverage, latency added per turn |
| Observability and maintainability | 20% | Minutes from a failing eval row to the cause in Phoenix; which fixes need a deploy (prompts and graph code do; guardrail policy changes don't) |
| Licensing and platform fit | 20% | MIT for every LangGraph.js package we use; Assistants and the self-hosted Agent Server need a LangSmith Enterprise licence; per-tenant config would be ours to build |
| Cost per conversation | 10% | Measured tokens and dollars per attack conversation, guard off and on, against the estimate |

#### 2. Cleanup

**Changes**: Bring the repo report onto the same template as Confluence, and drop the Anthropic API figures from the repo report as already done on Confluence. Re-fetch the page before replacing it.

### Success Criteria:

#### Manual Verification:

- [ ] The user reads the scorecard on Confluence and agrees each row matches the evidence

---

## Phase 6: Review and commit

Run `/snappt:code-review` on the branch, fix what it finds, run the full test suite, and commit in logical pieces (guardrail, evals port, docs). No push.

## Testing Strategy

### Unit Tests:

- Config both-or-neither, model `guardrailConfig` wiring, a `guardrail_intervened` turn through the graph
- `checkRetrieved`: off, block, mask-only, error
- The LangGraph stream reducer on recorded frames

### Manual Testing Steps:

1. Turn the guard on in `values-dev.yaml`, send an SSN, and see the canned block reply.
2. Ask the planner for hotels, and check the spans and that phone numbers survive.
3. Run one attack category, then both full runs.

## Performance Considerations

Each Converse call with a guardrail adds the guardrail's time before the first token. Each search adds one `ApplyGuardrail` call (1.1 to 1.8 s from the CLI, CLI startup included). We'll measure both in Phase 4 and report them under guardrail integration. `ApplyGuardrail` is billed per 1,000 characters per policy, so web results are the main cost.

## Migration Notes

None. The guard is off by default, and the eval package is new.

## References

- Research: `thoughts/shared/research/2026-12-02-DEV-1812-guardrails-and-promptfoo.md`
- Earlier plan: `thoughts/shared/plans/2026-12-01-DEV-1812-langgraph-bedrock.md`
- Attack guide: `~/Downloads/ATTACKS-GUIDE.md`, branch `feature/dev-1807-promptfoo-evals`
- Stream parsing: `scripts/play-langgraph.ts:120-176`

## Open Questions

- "Measured cost vs. the model's estimate": the plan assumes an estimate we compute up front from prompt sizes and turns. If the team has its own cost model, Phase 5 compares against that instead.

## Revision Log

- 2026-12-03: First draft, after the user chose to copy only `packages/evals`, guard the model and retrieved text, keep the guard behind a chart value that's off by default, and run the attacks without Tavily, guard off and on.
- 2026-12-03: Phases 3 to 5 done. Evals ported with a LangGraph provider; 30 search-free attacks ran guard off and on (29 pass, 1 echo fail each; 6 turns blocked by the prompt-attack filter); the spike report and Confluence page now lead with the five-criteria scorecard. The "model's estimate" question stays open in the report.
