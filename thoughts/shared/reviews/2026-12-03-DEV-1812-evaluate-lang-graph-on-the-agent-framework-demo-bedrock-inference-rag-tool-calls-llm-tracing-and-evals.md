# Code review, round 2: DEV-1812 guardrails and LangGraph evals

**Status:** APPROVED WITH CONDITIONS, now met: both Majors are fixed and checked live.

**Purpose:** Guard LangGraph's model calls and retrieved text with Bedrock Guardrails, and run DEV-1807's Promptfoo suite against LangGraph.
Evidence: the plan `thoughts/shared/plans/2026-12-03-DEV-1812-guardrails-evals-and-criteria.md`, Phases 1 to 3.

Scope: the uncommitted changes on the branch (`git diff HEAD` plus `apps/langgraph/src/guardrail*.ts` and the LangGraph files in `packages/evals`). The rest of `packages/evals` was copied from DEV-1807 and wasn't reviewed. Round 1 (`2026-12-02-…md`) covered the committed work.

Reviewers: pragmatic-code-review, security-sentinel, simplicity-reviewer, risk-analyst, and a general-purpose backend pass. Wave 2 ran with Wave 1 because the diff has more than 10 files. Synthesis was done inline: the orchestrator checked each Major against the code and the live stack instead of spawning verifiers.

## Must fix

### - [x] Comment 1: One blocked message locks the guest out of the conversation

- **File:** `apps/langgraph/src/graph.ts`
- **Line:** 225
- **Criticality:** Major
- **Raised by:** RISK-1, BACK-1, PRAG-7
- **Comment:**
  Converse checks the whole history against the guardrail on every call, and the blocked guest message stayed in state. Reproduced live with the guard on: after "My SSN is 123-45-6789…" was blocked, "Lisbon, Portugal" and "a friend's wedding" got the same canned reply. `@langchain/aws` can't send `guardContent`, so the graph now swaps the guest's last message for `BLOCKED_GUEST_MESSAGE` when a call ends with `guardrail_intervened`.
- **Fixed:** `withBlockedRemoved` in `graph.ts`, used by `intakeAgent` and `planner`; test "drops the blocked message from history…" in `bedrockLoop.spec.ts`. Live rerun: the next two turns answered normally.

### - [x] Comment 2: The guardrail trace streams to the browser

- **File:** `apps/langgraph/src/models.ts`
- **Line:** 38
- **Criticality:** Major
- **Raised by:** SEC-1, BACK-2
- **Comment:**
  With `trace: 'enabled'`, `@langchain/aws` copies the ConverseStream metadata, guardrail trace included, into `response_metadata` (`message_outputs.js:169-172`), and `messageDict` sends it to the browser and the checkpoint. The trace can hold the model's output before the guardrail acted, so a blocked or masked reply could be read from DevTools. Nothing read the trace.
- **Fixed:** the trace is off. Live: the blocked turn's stream has no `trace` or `modelOutput` key.

## Worth doing now (done)

| # | Severity | Where | What was wrong | Fix |
|--:|---|---|---|---|
| 3 | Minor | `guardrail.ts:37` | Topic blocks read `topicPolicy:DENY` | Prefer the entry's name, then its type |
| 4 | Minor | `graph.ts:103`, `prompts.ts:83` | `kbPassages: null` doc missed the guard | Says "failed or the guard withheld it" |
| 5 | Minor | `leakage.ts:83` | Doc cited "Ticket 2's plan" | Dropped |
| 6 | Minor | `evals/README.md:56,97` | Said only Inkeep exists | Names both providers and routes |
| 7 | Minor | `streams/langgraph.spec.ts` | No resumed-turn test | Added |
| 8 | Nit | `guardrail.spec.ts:141-143` | Magic `status: 2`, restore in test body | `SpanStatusCode.ERROR`, `afterEach` |

## Leave for later

- PRAG-2: `emptyTurn` and `SessionOptions` are imported from `inkeep.ts`; move them to `backends/http.ts`.
- PRAG-4, BACK-7: the guard returns the `WITHHELD` string rather than `{ withheld, text }`.
- PRAG-5, BACK-4: a failed check is counted as a block; split `guardrail.outcome=error` and tell the model the results were unavailable.
- BACK-3, RISK-4: no span or eval field records a model-level block (`finish_reason`), so Promptfoo can't tell a block from a refusal.
- BACK-6: `guardrail.apply` spans carry no conversation id of their own.
- BACK-8: a block in the middle of a streamed reply isn't tested.
- BACK-9: the leakage check treats only non-public articles as internal.
- BACK-11: a timed-out eval turn drops the events it already received.
- BACK-12: the chart doesn't refuse `version: DRAFT`.
- RISK-3: Converse guardrail text units grow with history length and aren't counted.
- RISK-5: no retry when `ApplyGuardrail` is throttled.
- RISK-6: one flagged passage withholds all of them.
- RISK-2 (partly answered): a guest message with a phone number and email was not blocked (live check). Whether hotel numbers in search results reach the model unmasked is still unchecked.

## Pre-existing issues

- BACK-13: in `content` mode, OpenInference spans carry retrieved text. By design for dev; already listed under the spike's observability gaps.

## Refuted findings

- SIMP-1 (Major): `values-dev.yaml` has `guardrail.enabled: true` and `kbMode: tool`. These are local test values for the attack runs and are not committed; the committed file keeps `enabled: false` and `kbMode: 'off'`.

## Severity audit

| Finding | Filed as | Final | Why |
|---|---|---|---|
| RISK-1 / BACK-1 / PRAG-7 | Major / Major / Minor | Major | Reproduced live: a locked thread is a wrong outcome |
| SEC-1 / BACK-2 | Major / Major | Major | Library source shows the trace reaches `response_metadata`, and `messageDict` streams it |
| SIMP-1 | Major | Refuted | Local-only values |
| RISK-2 | Major | Minor | The feared block on masked input didn't happen live; the model-side masking question stays open |

Run notes: the terminal-format self-check ran (Purpose, Severity audit, Pre-existing, Refuted and JSON sections are present). Tests after the fixes: LangGraph 119 passed, evals 120 passed; typecheck and lint pass for both packages.

```json
{
  "schema": "snappt.findings/v1",
  "round": 2,
  "status": "APPROVED WITH CONDITIONS",
  "findings": [
    { "id": "RISK-1", "file": "apps/langgraph/src/graph.ts", "line": 225, "severity": "Major", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "SEC-1", "file": "apps/langgraph/src/models.ts", "line": 38, "severity": "Major", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "PRAG-6", "file": "apps/langgraph/src/guardrail.ts", "line": 37, "severity": "Minor", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "SIMP-2", "file": "apps/langgraph/src/graph.ts", "line": 103, "severity": "Minor", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "SIMP-3", "file": "packages/evals/src/rag/leakage.ts", "line": 83, "severity": "Minor", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "PRAG-1", "file": "packages/evals/README.md", "line": 97, "severity": "Minor", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "PRAG-3", "file": "packages/evals/src/streams/langgraph.spec.ts", "line": 16, "severity": "Minor", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "PRAG-8", "file": "apps/langgraph/src/guardrail.spec.ts", "line": 143, "severity": "Nit", "disposition": "Fix now", "outcome": "fixed" },
    { "id": "SIMP-1", "file": "deploy/helm/travel-agent/values-dev.yaml", "line": 67, "severity": "Major", "disposition": "Refuted" },
    { "id": "BACK-13", "file": "deploy/helm/travel-agent/templates/langgraph.yaml", "line": 46, "severity": "Minor", "disposition": "Pre-existing" }
  ]
}
```
