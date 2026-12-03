---
ticket: DEV-1812
file: apps/langgraph/src/models.ts
pattern: Guardrail trace streams to the browser
status: FIXED
decided_on: 2026-12-03
decided_by: David Wagnon
rationale: trace removed from guardrailConfig; @langchain/aws copied it into response_metadata, which streams to the browser
ref_review: thoughts/shared/reviews/2026-12-03-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  -            trace: 'enabled' as const,
---
