---
ticket: DEV-1812
file: scripts/bedrock-credentials.sh
pattern: failed key generation overwrites a working key with an empty one
status: FIXED
decided_on: 2026-12-02
decided_by: David Wagnon
rationale: Fixed in this branch after the round 1 review.
ref_review: thoughts/shared/reviews/2026-12-02-DEV-1812-evaluate-lang-graph-on-the-agent-framework-demo-bedrock-inference-rag-tool-calls-llm-tracing-and-evals.md
code_evidence: |
  -    write_secret "$api_secret" "$tmp/api.env"
  -      printf 'LANGGRAPH_BEDROCK_API_KEY=%s\n' "$(AWS_PROFILE="$profile" NODE_NO_WARNINGS=1 node scripts/bedrock-short-term-key.mjs)" >"$tmp/langgraph.env"
  +      key=$(AWS_PROFILE="$profile" NODE_NO_WARNINGS=1 node scripts/bedrock-short-term-key.mjs)
  +      [[ -n $key ]] || { echo "No Bedrock key was generated; the Secrets are unchanged." >&2; exit 1; }
  +      printf 'LANGGRAPH_BEDROCK_API_KEY=%s\n' "$key" >"$tmp/langgraph.env"
  +    write_secret "$api_secret" "$tmp/api.env"
---
