---
ticket: DEV-1812
file: deploy/helm/travel-agent/values-dev.yaml
pattern: dev defaults to Bedrock with no warning when credentials are missing
status: FIXED
decided_on: 2026-12-02
decided_by: David Wagnon
rationale: Fixed in this branch after the round 1 review.
ref_review: thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  -  # Start a new conversation after switching provider: a checkpoint saved on one
  -  # carries content blocks the other rejects.
  +  # Claude on Bedrock: set both enabled flags to true, then run `make bedrock-key`
  +  # (again after each SSO login). Start a new conversation after switching
  +  # provider: a checkpoint saved on one carries content blocks the other rejects.
  -    enabled: true
  +    enabled: false
  -    enabled: true
---
