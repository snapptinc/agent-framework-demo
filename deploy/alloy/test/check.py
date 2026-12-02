"""Reads the receiver's debug output (stdin) and checks the token metrics."""

import re
import sys

text = sys.stdin.read()
TOKENS, INPUT = "travel_agent.llm.tokens", "travel_agent.llm.input_tokens"
A, B = "anthropic", "aws.bedrock"
expected = {
    (TOKENS, "travel-agent-langgraph", A, "input"): 128, (TOKENS, "travel-agent-langgraph", A, "output"): 7,
    (TOKENS, "travel-agent-parlant", A, "input"): 4013, (TOKENS, "travel-agent-parlant", A, "output"): 88,
    (TOKENS, "travel-agent-inkeep", A, "input"): 10311, (TOKENS, "travel-agent-inkeep", A, "output"): 118,
    (TOKENS, "travel-agent-inkeep", B, "input"): 500, (TOKENS, "travel-agent-inkeep", B, "output"): 20,
    # 11 + 10 (the span without cache attributes) uncached.
    (INPUT, "travel-agent-langgraph", A, "uncached"): 21, (INPUT, "travel-agent-langgraph", A, "cache_read"): 100,
    (INPUT, "travel-agent-langgraph", A, "cache_write"): 7,
    (INPUT, "travel-agent-parlant", A, "uncached"): 1013, (INPUT, "travel-agent-parlant", A, "cache_read"): 0,
    (INPUT, "travel-agent-parlant", A, "cache_write"): 3000,
    (INPUT, "travel-agent-inkeep", A, "uncached"): 26, (INPUT, "travel-agent-inkeep", A, "cache_read"): 10085,
    (INPUT, "travel-agent-inkeep", A, "cache_write"): 200,
    (INPUT, "travel-agent-inkeep", B, "uncached"): 100, (INPUT, "travel-agent-inkeep", B, "cache_read"): 400,
    (INPUT, "travel-agent-inkeep", B, "cache_write"): 0,
}
got = {}
# The debug exporter prints each ResourceMetrics block, its metrics, then their data points.
# Every series is labelled with its provider, Inkeep's included (filled in by the transform),
# so a missing or wrong provider shows up as an unexpected key.
for block in text.split("ResourceMetrics #")[1:]:
    svc = re.search(r"service\.name: Str\(([^)]+)\)", block)
    if not svc:
        continue
    for metric in block.split("Metric #")[1:]:
        name = re.search(r"-> Name: ([\w.]+)", metric)
        if not name or name.group(1) not in (TOKENS, INPUT):
            continue
        for dp in metric.split("NumberDataPoints #")[1:]:
            t = re.search(r"gen_ai\.token\.type: Str\((\w+)\)", dp)
            v = re.search(r"Value: (\d+)", dp)
            p = re.search(r"gen_ai\.provider\.name: Str\(([\w.]+)\)", dp)
            if t and v:
                key = (name.group(1), svc.group(1), p.group(1) if p else None, t.group(1))
                got[key] = max(got.get(key, 0), int(v.group(1)))
bad = {k: (got.get(k), want) for k, want in expected.items() if got.get(k) != want}
extra = sorted(set(got) - set(expected), key=str)
if bad or extra:
    print("FAIL", {"mismatched": bad, "unexpected": extra, "got": got})
    sys.exit(1)
print("PASS", got)
