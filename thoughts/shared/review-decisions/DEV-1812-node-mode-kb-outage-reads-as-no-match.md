---
ticket: DEV-1812
file: apps/langgraph/src/prompts.ts
pattern: node mode KB outage reads as no match
status: FIXED
decided_on: 2026-12-02
decided_by: David Wagnon
rationale: Fixed in this branch after the round 1 review.
ref_review: thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  -import { formatPassages } from './tools/kbSearch.js';
  +import { KB_UNAVAILABLE, formatPassages } from './tools/kbSearch.js';
  -/** How the planner gets help articles: as a tool, or retrieved before it runs. */
  +/**
  + * How the planner gets help articles: as a tool, or retrieved before it runs.
  + * In node mode, `passages: null` means the retrieval failed.
  + */
  -  { mode: 'tool' } | { mode: 'node'; passages: readonly KbPassage[] };
---
