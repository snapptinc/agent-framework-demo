---
ticket: DEV-1812
file: deploy/helm/travel-agent/templates/langgraph.yaml
pattern: langgraph pod mounts AWS credentials with Bedrock off
status: FIXED
decided_on: 2026-12-02
decided_by: David Wagnon
rationale: Fixed in this branch after the round 1 review.
ref_review: thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  -{{- end -}}
  +{{- end -}}
---
