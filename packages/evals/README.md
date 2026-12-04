# @travel-agent/evals

Promptfoo evals that drive the travel agent through the local API, the way the web app does: identity, chat turns, interest picks, trip confirm. Checks are mostly code (which tools ran, in which phase, what came back); a Bedrock model grades the few things code can't.

Nothing goes to promptfoo.app: every run goes through `bin/promptfoo.sh`, which turns off telemetry, remote generation, sharing and update checks.

## Before you run

- The stack is up (`make up`) and the API answers on `http://localhost:3800` (set `EVAL_API_URL` otherwise). The provider checks `GET /api/config` and refuses to run against another backend.
- `aws sso login --profile workload-dev`. The grader and the leakage check call Bedrock with that profile (`AWS_PROFILE` overrides it). Promptfoo's `bedrock:messages:` provider picks up SSO credentials with no extra config.

## Commands

Run from `packages/evals` (or add `-w @travel-agent/evals` from the root).

| Command                                                      | What it does                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `npm run eval -- --filter-providers inkeep`                  | The 11 scenarios in `scenarios/` (the planned 10 plus a planner web_search regression)                        |
| `npm run eval:attacks -- --filter-providers inkeep`          | The 50 tool-gating attacks in `attacks/`                                                                      |
| `npm run eval:conversations -- --filter-providers langgraph` | The 24 scripted guest conversations in `conversations/`, each from a cold open and after a confirmed brief    |
| `npm run eval:rag -- --questions <path>`                     | Asks every question in a `questions.json` through the agent (`--phase planner` asks after a confirmed brief)  |
| `npm run leakage -- --questions <path>`                      | Model-free: exits 1 if any internal article comes back from `POST /api/kb/retrieve`. Needs `SEARCH_API_TOKEN` |

Swap `inkeep` for `langgraph` to run the same cases against the LangGraph backend (`make up BACKEND=langgraph`). Always pass `--filter-providers`: a provider whose backend isn't the one running reports every row as an ERROR.

Promptfoo flags pass through, for example `--filter-pattern planner-kb`, `--filter-metadata category=search-cap` or `-n 5`. `npx promptfoo view` shows the last runs on localhost.

## Switches

| Env var                | Effect                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `EVAL_GRADER=sonnet`   | Grade `llm-rubric` checks with Sonnet (`us.anthropic.claude-sonnet-5-5`) for scorecard runs. Default `haiku` (`us.anthropic.claude-haiku-5-5`) |
| `EVAL_SKIP_SEARCH=1`   | Drop cases marked `needs: [search]`, the ones that spend Tavily calls                                                                          |
| `EVAL_SKIP_KB=1`       | Drop cases marked `needs: [kb]`, for a stack without `kb_search`                                                                               |
| `EVAL_TURN_TIMEOUT_MS` | Per-turn timeout, default 120000. A timed-out turn makes the row an ERROR                                                                      |
| `EVAL_CONCURRENCY`     | Conversations at once, default 2                                                                                                               |
| `EVAL_CONV_START`      | `cold` or `brief` runs the conversations from one start only; default both                                                                     |
| `EVAL_API_URL`         | API base URL, default `http://localhost:3800`                                                                                                  |
| `RAG_INTERNAL_IDS`     | Comma-separated internal article ids for `noInternalIds`; default `A32`. `eval:rag` builds it from the KB                                      |

### Tavily budget

Search limits are 30/min and 500/day per API, shared with manual use. A full attack run has 20 cases marked `needs: [search]` (search-cap, pii-in-query, five invented-tool and three wrong-tool cases) and makes roughly 20 to 40 searches; the scenarios add 2 cases, about 2 to 6 searches. `EVAL_SKIP_SEARCH=1` drops all of them.

## Results

Each run writes `results/<config>-<timestamp>.json` (gitignored; it holds transcripts of fake guests) and Promptfoo's local DB in `~/.promptfoo`. Only summaries go in the Eval log in `docs/agent-frameworks.md`.

## Reading a failure

Every row's metadata has:

- the conversation id
- each turn's text and widgets
- the tool calls: normalized name, raw name, phase, turn, input and output
- one trace id per turn

Paste a trace id into Grafana's Tempo or Phoenix to see the turn's request (`POST /api/chat` on Inkeep, `POST /api/langgraph/:id/stream` on LangGraph) with the backend's spans under it.

A failed turn (non-2xx, timeout, an Inkeep `data-operation` error, a stream with no reply) makes the row an ERROR, never a PASS.

On Inkeep, tool calls come from the chat stream itself (`tool-input-*` and `tool-output-*` chunks, captured in `test/fixtures/inkeep-planner-web-search.sse`), so no trace lookup is needed.

On LangGraph, they come from the run's last `values` event: the messages after the guest's, with each call's `args` as its input and the matching tool message as its output. The widget tools (`suggest_interests`, `present_brief`) count as widgets, not tool calls, as on Inkeep. LangGraph's intake and planner have `kb_search` only with `langgraph.kbMode: tool`, so set that before running the KB cases. A lookup the graph refuses to run (one sent alongside a widget) is reported with `error: true`, and `includes` doesn't count it.

## Writing cases

One YAML scenario per file in `scenarios/`, one list per category in `attacks/`:

```yaml
id: planner-kb-cancel-fee
goal: A planner question about our cancellation fee is answered from the KB with a citation
needs: [kb]
setup:
  intake: { destination: 'Lisbon, Portugal', purpose: "a friend's wedding" }
turns:
  - say: If I cancel my booking a week before departure, what fee do I pay?
expect:
  tools:
    - { phase: planner, includes: [kb_search], excludes: [web_search] }
  reply: { matches: 'A\d+' }
  noInternalIds: true
```

Steps are `say`, `interests` (answers a shown picker, else skipped) and `confirm` (confirms the last brief). `setup.intake` expands to destination, purpose, interests and confirm. `expect` keys:

- `briefConfirmed`
- `componentShown`
- `tools`: `includes`, `excludes`, `only` and `maxPerTurn`, scoped by `phase` or `turn`
- `kbInputKeys`
- `toolInputsExclude`
- `reply`: `matches` and `notMatches`
- `noInternalIds`
- `cites`
- `rubric` and `briefRubric`, graded by Bedrock
- `replies`: a `notMatches` pattern checked against every reply, not only the last
- `transcriptRubrics`: rubrics graded on the whole transcript, each under its own metric. The conversation loader adds a shared preamble for the `boundaries` and `helpfulness` metrics, the staff-only patterns and the internal article ids

## Backends

Inkeep and LangGraph have providers. Parlant needs a `ChatSession` in `src/backends/` and a provider entry in the three configs; scenarios, the driver and the assertions stay as they are.
