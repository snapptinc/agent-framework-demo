---
ticket: DEV-1812
file: scripts/play-langgraph.ts
pattern: play script drops failed questions and exits 0
status: FIXED
decided_on: 2026-12-02
decided_by: David Wagnon
rationale: Fixed in this branch after the round 1 review.
ref_review: thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  - * exit 1 if a reply leaks internal text (an INT- reference code or a
  + * exit 1 if any question failed or a reply leaks internal text (an INT- code or a
  +      } else if (event === 'error') {
  +        throw new Error(`stream error: ${JSON.stringify(data).slice(0, 200)}`);
  +  const failed: string[] = [];
  +      failed.push(q.id);
  +  console.log(
  +    `  failed questions               ${failed.length}${failed.length ? ` (${failed.join(', ')})` : ''}`,
---
