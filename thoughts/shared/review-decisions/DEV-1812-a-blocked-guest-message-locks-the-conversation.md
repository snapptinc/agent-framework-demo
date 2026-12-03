---
ticket: DEV-1812
file: apps/langgraph/src/graph.ts
pattern: A blocked guest message locks the conversation
status: FIXED
decided_on: 2026-12-03
decided_by: David Wagnon
rationale: Converse rechecks the whole history; the graph now replaces the blocked guest message with a placeholder
ref_review: thoughts/shared/reviews/2026-12-03-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  const guest = messages.findLast((m) => HumanMessage.isInstance(m));
  return guest?.id
    ? [
        new HumanMessage({ id: guest.id, content: BLOCKED_GUEST_MESSAGE }),
        response,
      ]
    : [response];
---
