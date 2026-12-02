---
ticket: DEV-1812
file: deploy/helm/travel-agent/templates/langgraph-egress.yaml
pattern: egress policy not tied to Bedrock and comments overstate it
status: FIXED
decided_on: 2026-12-02
decided_by: David Wagnon
rationale: Fixed in this branch after the round 1 review.
ref_review: thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  -{{- if and .Values.langgraph.enabled .Values.langgraph.egressPolicy.enabled }}
  -{{- /* Dev proof only: blocks the listed ranges on 443 and allows all other egress. */}}
  +{{- if and .Values.langgraph.enabled .Values.langgraph.bedrock.enabled .Values.langgraph.egressPolicy.enabled }}
  +{{- /* Dev proof only: blocks the listed ranges and allows all other egress. Off with Bedrock off, so the Anthropic path still works. */}}
  -      ports:
  -        - protocol: TCP
  -          port: 443
---
