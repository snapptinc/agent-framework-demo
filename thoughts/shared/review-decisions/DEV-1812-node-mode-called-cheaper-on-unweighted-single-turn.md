---
ticket: DEV-1812
file: docs/agent-frameworks.md
pattern: node mode called cheaper on unweighted single-turn numbers
status: FIXED
decided_on: 2026-12-02
decided_by: David Wagnon
rationale: Fixed in this branch after the round 1 review.
ref_review: thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  -- **Tool mode answers best, node mode is cheaper and predictable.** Tool mode got the
  -  required facts in 33 of 37 replies at 5.6k input tokens a question; node mode 31 at
  -  3.1k, but it retrieves on every turn (greetings too) and adds about a second before
  -  the first text. Node mode's passages change the system prompt, so most of its input
  -  is cache writes.
  +- **Tool mode answers best; node mode is predictable but not clearly cheaper.** Tool
  +  mode got the required facts in 33 of 37 replies, node mode 31. Raw input was 5.6k a
  +  question in tool mode and 3.1k in node mode, but weighted the way it's billed (cache
---
