# Code Review: DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals

**Date:** 2026-12-02
**Ticket:** DEV-1812
**Plan:** thoughts/shared/plans/2026-12-01-DEV-1812-langgraph-bedrock.md
**Mode:** adaptive
**Round:** 1
**Reviewed At:** a65790d + working tree (2026-12-02T12:30:00-06:00)
**Overall Status:** APPROVED WITH CONDITIONS

> **Comment numbers are global across the report, not per-section.** Critical findings are 1..K, Major are K+1..M, Minor are M+1..N, Nit are N+1..end.

---

## Executive Summary

The LangGraph-on-Bedrock spike matches its plan closely. The model factory keeps the provider in one place, the graph changes are small, the shared KB endpoint filters for guests twice and fails closed, and offline tests run the real `ChatBedrockConverse` against a fake client that rejects what Bedrock rejects. Two Majors must change before merge. The dev values now turn Bedrock on for everyone, which leaves a teammate without a fresh `make bedrock-key` with a LangGraph chat that fails every turn and gives no warning. The credentials script can also overwrite a working key with an empty one and still report success. Fix those two first, then the five small items marked "Fix now".

3 findings verified: 2 gate the verdict, 0 pre-existing, 1 refuted, 1 severity adjustment.

**Risk Level:** Medium

**Key Statistics:**

| Metric | Value |
|--------|-------|
| Files Changed | 56 (working tree; code, chart, scripts, docs) |
| Agents Used | 5 reviewers (pragmatic, security, simplicity, risk, backend deep pass) + 1 verifier |
| Critical Issues | 0 |
| Major Issues | 2 |
| Minor Issues | 17 |
| Nit Issues | 5 |

---

## Findings Table

| #  | Severity | Location | Finding | Recommendation | Disposition |
|----|----------|----------|---------|----------------|-------------|
| 1 | Major | values-dev.yaml:67 | Dev defaults to Bedrock; no warning without creds | Revert dev flags to false, or warn at startup | Fix now |
| 2 | Major | bedrock-credentials.sh:54 | Failed key generation writes an empty key | Capture the key first and fail if empty | Fix now |
| 3 | Minor | langgraph-egress.yaml:1 | Policy not tied to Bedrock; comments wrong | Gate on bedrock.enabled; fix the comments | Fix now |
| 4 | Minor | langgraph.yaml:39 | AWS secret refs mounted with Bedrock off | Move the block inside `if .enabled` | Fix now |
| 5 | Minor | graph.ts:334 | Node-mode KB outage reads as "no match" | Mark failure and render the unavailable line | Fix now |
| 6 | Minor | play-langgraph.ts:221 | Failed questions dropped; can exit 0 | Count failures and exit non-zero | Fix now |
| 7 | Minor | agent-frameworks.md (Eval log) | "Node mode is cheaper" not cost-weighted | Reword: unweighted, single-turn only | Fix now |
| 8 | Minor | graph.ts:326 | KB failure logs lose the HTTP status | Log the status KbClient already has | Defer |
| 9 | Minor | history.ts:155 | Capped call puts results in the guest turn | Label as third-party or keep a separate turn | Defer |
| 10 | Minor | graph.ts:346 | Parallel calls can exceed the lookup cap | Answer calls over the cap in the search node | Defer |
| 11 | Minor | bedrock-credentials.sh:33 | Pods get full SSO role credentials | Scope with a session policy or assume-role | Defer |
| 12 | Minor | kb.service.ts:39 | Unsalted 8-char query hash in logs | HMAC with a deployment secret, or len only | Defer |
| 13 | Minor | kb.service.ts:39 | KB logs carry no conversation id | Pass a request or conversation id through | Defer |
| 14 | Minor | llmUsage.ts:37 | Usage span has no thread id | Add thread_id from the run metadata | Defer |
| 15 | Minor | kb.retriever.ts:113 | Chunks of one article come back repeated | Group passages by article id | Defer |
| 16 | Minor | main.ts:23 | KB mode on without SEARCH_API_TOKEN is silent | Warn at startup | Defer |
| 17 | Minor | graphLive.spec.ts:84 | Live resume path only checked if a widget shows | Force a widget turn in the live test | Defer |
| 18 | Minor | graph.ts:160 | One-character guest message gets a KB 400 | Fall back to the brief under 2 chars | Defer |
| 19 | Minor | kbSearch.ts:16 | KbArtifact unused; its comment is false | Drop the artifact or fix the comment | Defer |
| 20 | Nit | models.ts:44 | Dead `thinking ? … : {}` branches | Spread `thinkingFor(name)` directly | Defer |
| 21 | Nit | apiClient.ts:100 | maxResults always 4, the server default | Send the query only | Defer |
| 22 | Nit | DEV-1812 plan:783 | Plan lists two tests that were cut | Remove those rows | Defer |
| 23 | Nit | kb.service.ts:68 | Happy-path `kb ok` logs at info | Match the search module, or debug | Defer |
| 24 | Nit | kb.controller.ts:16 | KB endpoint has no rate cap | Reuse the search limiter if it matters | Defer |

---

## Quality Dimensions

| Dimension | Score | Notes |
|-----------|-------|-------|
| Correctness | 8 | Graph, KB filter and usage accounting are right and checked live; the gaps are in dev defaults and one script. |
| Robustness | 6 | Credential expiry, missing Secrets and a failing key generator all fail silently until the first turn. |
| Maintainability | 8 | Provider logic lives in `buildModels`; the KB module copies the search module's shape. A few dead branches. |
| Testability | 8 | Fake Bedrock client encodes Bedrock's real rejections; opt-in live specs exist. Test pinning wasn't probed (files untracked). |
| Performance | 7 | The capped call and node mode miss the cache by design; the write-up's cost comparison needs weighting. |
| Security | 8 | Guest filter at Bedrock and in code, no text in logs or spans, key blanked in the pod. Dev pods hold broad SSO credentials. |
| Observability | 6 | Usage span and kb log lines carry no guest text, but no conversation id, and KB failures lose their HTTP status. |

---

## Unified Recommendations

### Must Fix (Critical)

The reviewers filed no Critical findings.

### Should Fix (Major)

### - [x] Comment 1: Dev now defaults to Bedrock, with no warning when credentials are missing

- **File:** `deploy/helm/travel-agent/values-dev.yaml`
- **Line:** 67
- **Criticality:** Major
- **Comment:**
  `values-dev.yaml` turns on `langgraph.bedrock` and the egress policy, so the chart blanks `ANTHROPIC_API_KEY` and blocks Anthropic, while the AWS Secret refs are optional and only `make bedrock-key` creates them. A teammate who runs `make up BACKEND=langgraph` without a fresh Secret, or anyone the morning after the SSO session expires, gets a Ready pod where every turn fails and nothing at startup says why. Either set both flags back to false and document the opt-in, or keep them and add a startup warning in `main.ts` when the provider is bedrock and no `AWS_BEARER_TOKEN_BEDROCK` or `AWS_ACCESS_KEY_ID` is set (reviewers RISK-5 and BACK-13 ask for the same startup line).

### - [x] Comment 2: A failed key generation overwrites a working key with an empty one

- **File:** `scripts/bedrock-credentials.sh`
- **Line:** 54
- **Criticality:** Major
- **Comment:**
  The key generator runs inside `printf`'s arguments, and `set -e` doesn't stop a script when such a command substitution fails (verified: `printf "x=%s\n" "$(false)"` under `set -euo pipefail` keeps going). So a failed generator writes an empty `LANGGRAPH_BEDROCK_API_KEY`, restarts both pods and prints the expiry as if it worked. Assign `key=$(...)` on its own line, check it isn't empty, then write the file.

### Consider (Minor)

### - [x] Comment 3: The egress policy isn't tied to Bedrock, and its comments overstate what it allows

- **File:** `deploy/helm/travel-agent/templates/langgraph-egress.yaml`
- **Line:** 1
- **Criticality:** Minor
- **Comment:**
  Setting `bedrock.enabled: false` to go back to Anthropic leaves Anthropic blocked, so that rollback fails too. The policy also allows only port 443 outside the cluster, not "everything else" as the template and `values.yaml` comments say. Gate the template on `bedrock.enabled` as well, and either drop the `ports` stanza or fix both comments.

### - [x] Comment 4: The LangGraph pod gets AWS credentials even with Bedrock off

- **File:** `deploy/helm/travel-agent/templates/langgraph.yaml`
- **Line:** 39
- **Criticality:** Minor
- **Comment:**
  The `credentialsSecret` block sits outside `if .enabled`, so an Anthropic-path pod still mounts the AWS refs, full role credentials in `role` mode. Move it inside the `enabled` branch.

### - [x] Comment 5: In node mode, a KB outage tells the model nothing matched

- **File:** `apps/langgraph/src/graph.ts`
- **Line:** 334
- **Criticality:** Minor
- **Comment:**
  On failure `retrieve` stores `[]`, so the prompt says "No help article matched." and the guest hears the articles don't cover it. Tool mode says the articles are unavailable and offers the Concierge Desk. Store a failure marker and render the unavailable wording; update the node-failure test in `graph.spec.ts`.

### - [x] Comment 6: The play script drops failed questions and can exit 0

- **File:** `scripts/play-langgraph.ts`
- **Line:** 221
- **Criticality:** Minor
- **Comment:**
  A failed `play()` is logged and skipped, so with the API down the script prints "0 questions" and exits 0, which is the plan's automated success check. Count failures, print them in the summary and exit non-zero when any failed.

### - [x] Comment 7: The write-up calls node mode cheaper on unweighted, single-turn numbers

- **File:** `docs/agent-frameworks.md`
- **Line:** Eval log, 2026-12-02 entry, "Findings"
- **Criticality:** Minor
- **Comment:**
  Node mode's input is mostly cache writes, billed above plain input, and its passages change the system prompt each turn, so its cost grows with conversation length. The runs were fresh single-turn conversations. Say the comparison is unweighted and single-turn, and drop "cheaper" until a weighted multi-turn run backs it.

### - [ ] Comment 8: KB failure logs lose the HTTP status

- **File:** `apps/langgraph/src/graph.ts`
- **Line:** 326
- **Criticality:** Minor
- **Comment:**
  `graph.ts` and `kbSearch.ts` log only `err.name`, which is always `Error` for `KbClient`, so a 401, 400 and 503 look the same. The client's message holds only the status, so log it or throw an error that carries `status`.

### - [ ] Comment 9: The capped call gives search results the guest's voice

- **File:** `apps/langgraph/src/history.ts`
- **Line:** 155
- **Criticality:** Minor
- **Comment:**
  `toolCallsAsText` merges search and KB results into user-role text next to the guest's words, so an instruction planted in a result carries more weight on that one call. No tools are bound then, so the reach is the reply text. Consider labeling them as third-party content, or keeping them out of the guest's message.

### - [ ] Comment 10: Parallel calls can exceed the three-lookup cap

- **File:** `apps/langgraph/src/graph.ts`
- **Line:** 346
- **Criticality:** Minor
- **Comment:**
  The cap is checked before each planner call, and one AI message can ask for several lookups, which the search node all runs. This was already true for `web_search`; the change extends it to `kb_search`. Answer calls over the cap in the search node with a "limit reached" result, as `prepareWidget` does.

### - [ ] Comment 11: Dev pods get the developer's full SSO role credentials

- **File:** `scripts/bedrock-credentials.sh`
- **Line:** 33
- **Criticality:** Minor
- **Comment:**
  The API pod always, and the LangGraph pod in `role` mode, get every permission of the workload-dev role, not just Bedrock. Fine on local k3d; for anything shared, export with a session policy or assume a role scoped to `bedrock:Retrieve` and `InvokeModel`.

### - [ ] Comment 12: The KB log's query hash is unsalted

- **File:** `apps/api/src/kb/kb.service.ts`
- **Line:** 39
- **Criticality:** Minor
- **Comment:**
  `len=` plus an unsalted 8-char sha256 lets someone with log access confirm a guessed short query. It copies the search module. Use an HMAC with a deployment secret, or log only the length.

### - [ ] Comment 13: KB logs carry no conversation id

- **File:** `apps/api/src/kb/kb.service.ts`
- **Line:** 39
- **Criticality:** Minor
- **Comment:**
  Neither the API's `kb` lines nor LangGraph's KB warnings carry a conversation or request id, so a KB failure can't be tied to a turn except through trace context. Pass an id through the client, or rely on trace ids and say so.

### - [ ] Comment 14: The usage span has no thread id

- **File:** `apps/langgraph/src/llmUsage.ts`
- **Line:** 37
- **Criticality:** Minor
- **Comment:**
  `handleChatModelStart` receives LangGraph's metadata, including `thread_id`, but the span doesn't record it. Adding it lets per-conversation cost be read from Tempo.

### - [ ] Comment 15: Several chunks of one article come back as separate passages

- **File:** `apps/api/src/kb/kb.retriever.ts`
- **Line:** 113
- **Criticality:** Minor
- **Comment:**
  Retrieve returns chunks, so one article can appear two or three times with the same `### Title (A06)` header and repeated ids in the event (seen in tool mode). Group by article id, or keep chunks but dedupe the ids.

### - [ ] Comment 16: KB mode without a search token fails quietly

- **File:** `apps/langgraph/src/main.ts`
- **Line:** 23
- **Criticality:** Minor
- **Comment:**
  With `LANGGRAPH_KB_MODE` on and no `SEARCH_API_TOKEN`, every lookup returns the fallback and nothing says why. Warn at startup, next to the existing token warnings.

### - [ ] Comment 17: The live test checks the widget resume only when a widget happens to show

- **File:** `apps/langgraph/src/graphLive.spec.ts`
- **Line:** 84
- **Criticality:** Minor
- **Comment:**
  If the model replies without a widget, the resume path (a tool result then guest text) isn't exercised on Bedrock. Phase 7's browser runs covered it, but the test can pass without it. Make the live turn deterministic, or assert that it paused.

### - [ ] Comment 18: A one-character guest message gets a KB 400 in node mode

- **File:** `apps/langgraph/src/graph.ts`
- **Line:** 160
- **Criticality:** Minor
- **Comment:**
  `kbQuery` returns "y" or "?" as is, which fails the API's 2-character minimum, so the browser gets a KB error event while the KB is up. Fall back to the brief when the message is under 2 characters.

### - [ ] Comment 19: The kb_search artifact is unused, and its doc comment is false

- **File:** `apps/langgraph/src/tools/kbSearch.ts`
- **Line:** 16
- **Criticality:** Minor
- **Comment:**
  The comment says the play script reads the artifact, but the script reads the `kb-search` event. Nothing reads the artifact. Drop it and return the text, or fix the comment if source chips are planned.

### Nit

### - [ ] Comment 20: Dead conditional in buildModels

- **File:** `apps/langgraph/src/models.ts`
- **Line:** 44
- **Criticality:** Nit
- **Comment:**
  `thinkingFor` always returns an object now, so both `thinking ? … : {}` spreads take the first branch. Spread the value directly.

### - [ ] Comment 21: KbClient takes a maxResults that is always the server default

- **File:** `apps/langgraph/src/apiClient.ts`
- **Line:** 100
- **Criticality:** Nit
- **Comment:**
  Both callers send 4, the API's default. Send the query only until a caller needs another count.

### - [ ] Comment 22: The plan still lists two tests that were cut

- **File:** `thoughts/shared/plans/2026-12-01-DEV-1812-langgraph-bedrock.md`
- **Line:** 783
- **Criticality:** Nit
- **Comment:**
  "Pattern being followed", the test inventory and the red-green order still name `bedrock-credentials.test.sh` and `scripts/lib/play.spec.ts`. Remove them.

### - [ ] Comment 23: The happy-path kb line logs at info

- **File:** `apps/api/src/kb/kb.service.ts`
- **Line:** 68
- **Criticality:** Nit
- **Comment:**
  The observability rules put happy-path exits at debug; the search module uses info. Pick one and match.

### - [ ] Comment 24: The KB endpoint has no rate cap

- **File:** `apps/api/src/kb/kb.controller.ts`
- **Line:** 16
- **Criticality:** Nit
- **Comment:**
  Web search has per-minute and daily limits; the KB endpoint doesn't. Only public articles come back and the planner caps lookups, so this matters only if the token leaks.

---

## Purpose

**Purpose:** Run the LangGraph agent on Claude through Bedrock Converse, with KB RAG and correct cost accounting.

Implemented: `buildModels` builds `ChatBedrockConverse` behind `LANGGRAPH_MODEL_PROVIDER`, and the plan's Phase 7 records a full browser conversation, three KB modes over 40 questions and an exact token match on the dev cluster. Test pinning was not verified in this environment: the probe on `apps/langgraph/src/models.ts:40` returned UNKNOWN (`unknown_kind: safety`) because the file is untracked; `bedrockLoop.spec.ts` and `models.spec.ts` name it and pass, but that is naming, not a probe. Commit, then rerun the probe to settle it.

---

## Pre-existing issues

These are real but present before this change; they belong in a ticket, not here.

None. (The parallel-call cap gap, comment 10, predates this change for `web_search` but is listed above because the change extends it to `kb_search`.)

---

## Refuted findings

- **BACK-1 (Major), `apps/langgraph/src/history.ts:163`:** "after a widget retry the planner sends two assistant turns in a row, which Converse rejects." The verifier ran `aws bedrock-runtime converse` with two consecutive assistant messages on `us.anthropic.claude-sonnet-5-5`; it returned `stopReason: end_turn` and a reply, no `ValidationException`. The history shape is real, but Bedrock accepts it, so no wrong outcome follows. This matches the live check recorded in the plan on 2026-12-02.

---

## Severity audit

| id(s) | location | filed tier | verdict | reachability | rubric tier | final tier | reason |
|---|---|---|---|---|---|---|---|
| PRAG-1+RISK-1 (+RISK-5, BACK-13 merged, filed Minor) | values-dev.yaml:67 | Major | CONFIRMED | DEMONSTRATED (tree state: no Secret or expired session) | Major | Major | unchanged |
| BACK-2+PRAG-3+RISK-3 (PRAG-3, RISK-3 filed Minor) | bedrock-credentials.sh:54 | Major | CONFIRMED | DEMONSTRATED (bash: `printf "x=%s\n" "$(false)"` continues under `set -e`) | Major | Major | unchanged; highest filed tier kept on merge |
| BACK-1 | history.ts:163 | Major | REFUTED | NONE | n/a | refuted | Converse accepts two assistant turns in a row (verifier ran it) |

Severity adjustments: 1 (the refuted row).

No ledger: `thoughts/shared/review-decisions/` doesn't exist, so the ledger clauses were skipped.

---

## Detailed Agent Reports

Condensed to each agent's finding ids and claims; full reports are in the session transcript.

<details>
<summary>pragmatic-code-review (multi-agent)</summary>

Plan compliance: Phases 1 to 8 met; Phase 7 automated criterion unmet (Q39 quoted-refusal false positive). PRAG-1 Major (dev default, comment 1). PRAG-2 Minor (comment 5). PRAG-3 Minor (comment 2). PRAG-4 Minor (comment 6). PRAG-5 Minor (comment 8). PRAG-6 Minor (comment 4). PRAG-7 Nit (comment 20). PRAG-8 Nit (comment 22).

</details>

<details>
<summary>security-sentinel</summary>

No Critical or Major. SEC-1 Minor, unsalted query hash (comment 12). SEC-2 Minor, full SSO credentials in dev pods (comment 11). SEC-3 Nit, no rate cap on the KB endpoint (comment 24). Clean patterns it confirmed:

- the guest filter runs twice and fails closed;
- only AWS error names are logged;
- usage spans carry no message text;
- the Anthropic key is blanked in the pod;
- the credentials script never prints values.

</details>

<details>
<summary>simplicity-reviewer</summary>

Complexity low. SIMP-1 Minor, unused KbArtifact and false comment (comment 19). SIMP-2 Minor, egress comments say "allows all other egress" (comment 3). SIMP-3 Minor, dead thinking conditionals (comment 20, filed as Nit by PRAG-7; kept at Nit as merged). SIMP-4 Nit, maxResults always 4 (comment 21).

</details>

<details>
<summary>risk-analyst (Wave 2)</summary>

Proceed with caution. RISK-1 Major (comment 1). RISK-2 Minor, egress not gated on Bedrock (comment 3). RISK-3 Minor (comment 2). RISK-4 Minor, KB logs lose status (comment 8). RISK-5 Minor, no startup signal (merged into comment 1). RISK-6 Minor (comment 5). RISK-7 Minor, parallel calls exceed cap (comment 10). RISK-8 Minor, results in the guest turn (comment 9). RISK-9 Minor, node mode rewrites the cache each turn (comment 7). RISK-10 Minor (comment 11). RISK-11 Minor, leak gate red and failures exit 0 (comment 6). Open questions it raised:

- Should dev default to Bedrock?
- Is node mode cheaper when cost-weighted and multi-turn?
- Does switching kbMode mid-conversation break Converse replay?
- Does `bedrockLoop.spec.ts` run in CI?

</details>

<details>
<summary>backend deep pass (general-purpose persona)</summary>

Lint, typecheck and tests pass on both packages. BACK-1 Major, refuted (see above). BACK-2 Major (comment 2). BACK-3 Minor, fake lacks alternation check and live resume is conditional (comment 17; the alternation part is moot given BACK-1's refutation). BACK-4 Minor (comment 9). BACK-5 Minor, pre-existing for web_search (comment 10). BACK-6 Minor, no canonical ids in KB logs (comment 13). BACK-7 Minor (comment 12). BACK-8 Minor, usage span lacks thread id (comment 14). BACK-9 Minor, short queries get a 400 and status is lost (comments 18 and 8). BACK-10 Minor, egress blocks all non-443 (comment 3). BACK-11 Minor, node mode and capped call skew the cost comparison (comment 7). BACK-12 Minor, duplicate chunks (comment 15). BACK-13 Minor, KB mode without token is silent (comment 16; also noted under comment 1). BACK-14 Nit, info-level happy path (comment 23).

</details>

---

## Machine-Readable Findings

```json findings
{
  "schema": "snappt.findings/v1",
  "source": {
    "command": "code-review",
    "report": "thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md",
    "ticket": "DEV-1812",
    "round": 1,
    "generated_at": "2026-12-02T12:30:00-06:00"
  },
  "findings": [
    {"id": 1, "severity": "major", "native_severity": "Major", "location": {"file": "deploy/helm/travel-agent/values-dev.yaml", "line": 67}, "finding": "Dev defaults to Bedrock; no warning without creds", "recommendation": "Revert dev flags to false, or warn at startup", "disposition": "fix_now", "agent": "pragmatic-code-review+risk-analyst", "verification": "confirmed", "gating": true},
    {"id": 2, "severity": "major", "native_severity": "Major", "location": {"file": "scripts/bedrock-credentials.sh", "line": 54}, "finding": "Failed key generation writes an empty key", "recommendation": "Capture the key first and fail if empty", "disposition": "fix_now", "agent": "backend+pragmatic-code-review+risk-analyst", "verification": "confirmed", "gating": true},
    {"id": 3, "severity": "minor", "native_severity": "Minor", "location": {"file": "deploy/helm/travel-agent/templates/langgraph-egress.yaml", "line": 1}, "finding": "Policy not tied to Bedrock; comments wrong", "recommendation": "Gate on bedrock.enabled; fix the comments", "disposition": "fix_now", "agent": "risk-analyst+simplicity-reviewer+backend"},
    {"id": 4, "severity": "minor", "native_severity": "Minor", "location": {"file": "deploy/helm/travel-agent/templates/langgraph.yaml", "line": 39}, "finding": "AWS secret refs mounted with Bedrock off", "recommendation": "Move the block inside if .enabled", "disposition": "fix_now", "agent": "pragmatic-code-review"},
    {"id": 5, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/graph.ts", "line": 334}, "finding": "Node-mode KB outage reads as no match", "recommendation": "Mark failure and render the unavailable line", "disposition": "fix_now", "agent": "pragmatic-code-review+risk-analyst"},
    {"id": 6, "severity": "minor", "native_severity": "Minor", "location": {"file": "scripts/play-langgraph.ts", "line": 221}, "finding": "Failed questions dropped; can exit 0", "recommendation": "Count failures and exit non-zero", "disposition": "fix_now", "agent": "pragmatic-code-review+risk-analyst"},
    {"id": 7, "severity": "minor", "native_severity": "Minor", "location": {"file": "docs/agent-frameworks.md", "line": null}, "finding": "Node mode called cheaper on unweighted numbers", "recommendation": "Reword: unweighted, single-turn only", "disposition": "fix_now", "agent": "risk-analyst+backend"},
    {"id": 8, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/graph.ts", "line": 326}, "finding": "KB failure logs lose the HTTP status", "recommendation": "Log the status KbClient already has", "disposition": "defer", "agent": "pragmatic-code-review+risk-analyst+backend"},
    {"id": 9, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/history.ts", "line": 155}, "finding": "Capped call puts results in the guest turn", "recommendation": "Label as third-party or keep a separate turn", "disposition": "defer", "agent": "risk-analyst+backend"},
    {"id": 10, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/graph.ts", "line": 346}, "finding": "Parallel calls can exceed the lookup cap", "recommendation": "Answer calls over the cap in the search node", "disposition": "defer", "agent": "risk-analyst+backend"},
    {"id": 11, "severity": "minor", "native_severity": "Minor", "location": {"file": "scripts/bedrock-credentials.sh", "line": 33}, "finding": "Pods get full SSO role credentials", "recommendation": "Scope with a session policy or assume-role", "disposition": "defer", "agent": "security-sentinel+risk-analyst"},
    {"id": 12, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/api/src/kb/kb.service.ts", "line": 39}, "finding": "Unsalted 8-char query hash in logs", "recommendation": "HMAC with a deployment secret, or len only", "disposition": "defer", "agent": "security-sentinel+backend"},
    {"id": 13, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/api/src/kb/kb.service.ts", "line": 39}, "finding": "KB logs carry no conversation id", "recommendation": "Pass a request or conversation id through", "disposition": "defer", "agent": "backend"},
    {"id": 14, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/llmUsage.ts", "line": 37}, "finding": "Usage span has no thread id", "recommendation": "Add thread_id from the run metadata", "disposition": "defer", "agent": "backend"},
    {"id": 15, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/api/src/kb/kb.retriever.ts", "line": 113}, "finding": "Chunks of one article come back repeated", "recommendation": "Group passages by article id", "disposition": "defer", "agent": "backend"},
    {"id": 16, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/main.ts", "line": 23}, "finding": "KB mode on without SEARCH_API_TOKEN is silent", "recommendation": "Warn at startup", "disposition": "defer", "agent": "backend"},
    {"id": 17, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/graphLive.spec.ts", "line": 84}, "finding": "Live resume checked only if a widget shows", "recommendation": "Force a widget turn in the live test", "disposition": "defer", "agent": "backend"},
    {"id": 18, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/graph.ts", "line": 160}, "finding": "One-character guest message gets a KB 400", "recommendation": "Fall back to the brief under 2 chars", "disposition": "defer", "agent": "backend"},
    {"id": 19, "severity": "minor", "native_severity": "Minor", "location": {"file": "apps/langgraph/src/tools/kbSearch.ts", "line": 16}, "finding": "KbArtifact unused; its comment is false", "recommendation": "Drop the artifact or fix the comment", "disposition": "defer", "agent": "simplicity-reviewer"},
    {"id": 20, "severity": "nit", "native_severity": "Nit", "location": {"file": "apps/langgraph/src/models.ts", "line": 44}, "finding": "Dead thinking conditional branches", "recommendation": "Spread thinkingFor(name) directly", "disposition": "defer", "agent": "simplicity-reviewer+pragmatic-code-review"},
    {"id": 21, "severity": "nit", "native_severity": "Nit", "location": {"file": "apps/langgraph/src/apiClient.ts", "line": 100}, "finding": "maxResults always 4, the server default", "recommendation": "Send the query only", "disposition": "defer", "agent": "simplicity-reviewer"},
    {"id": 22, "severity": "nit", "native_severity": "Nit", "location": {"file": "thoughts/shared/plans/2026-12-01-DEV-1812-langgraph-bedrock.md", "line": 783}, "finding": "Plan lists two tests that were cut", "recommendation": "Remove those rows", "disposition": "defer", "agent": "pragmatic-code-review"},
    {"id": 23, "severity": "nit", "native_severity": "Nit", "location": {"file": "apps/api/src/kb/kb.service.ts", "line": 68}, "finding": "Happy-path kb ok logs at info", "recommendation": "Match the search module, or debug", "disposition": "defer", "agent": "backend"},
    {"id": 24, "severity": "nit", "native_severity": "Nit", "location": {"file": "apps/api/src/kb/kb.controller.ts", "line": 16}, "finding": "KB endpoint has no rate cap", "recommendation": "Reuse the search limiter if it matters", "disposition": "defer", "agent": "security-sentinel"},
    {"id": 25, "severity": "major", "native_severity": "Major", "location": {"file": "apps/langgraph/src/history.ts", "line": 163}, "finding": "Two assistant turns in a row to Converse", "recommendation": "None: Converse accepts it", "disposition": "skip", "agent": "backend", "verification": "refuted", "gating": false}
  ]
}
```
