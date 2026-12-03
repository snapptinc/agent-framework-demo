#!/usr/bin/env bash
set -euo pipefail
export PROMPTFOO_DISABLE_TELEMETRY=1
export PROMPTFOO_DISABLE_REMOTE_GENERATION=true
export PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION=true
export PROMPTFOO_DISABLE_SHARING=1
export PROMPTFOO_DISABLE_UPDATE=1
export AWS_PROFILE="${AWS_PROFILE:-workload-dev}"
export AWS_REGION="${AWS_REGION:-us-west-2}"
cd "$(dirname "$0")/.."
export NODE_OPTIONS="${NODE_OPTIONS:-} --import $PWD/bin/offline.mjs"

config=promptfooconfig.yaml
args=("$@")
for ((i = 0; i < ${#args[@]}; i++)); do
  [[ "${args[i]}" == "-c" || "${args[i]}" == "--config" ]] && config="${args[i + 1]}"
done
mkdir -p results
out="results/$(basename "$config" .yaml)-$(date +%Y%m%d-%H%M%S).json"

exec npx promptfoo eval --no-cache --max-concurrency "${EVAL_CONCURRENCY:-2}" -o "$out" "$@"
