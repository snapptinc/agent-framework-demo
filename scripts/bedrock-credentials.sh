#!/usr/bin/env bash
# Writes the dev pods' AWS credentials as Secrets in the Tilt namespace, then
# restarts the pods. Prints Secret key names and expiry, never a value.
#   scripts/bedrock-credentials.sh key     LangGraph: a short-term Bedrock API key
#   scripts/bedrock-credentials.sh role    LangGraph: the profile's role credentials
#   scripts/bedrock-credentials.sh delete  removes both Secrets
# The API always gets role credentials: a Bedrock API key can't sign KB Retrieve.
# Values-dev.yaml names both Secrets. Run with AWS_PROFILE set (make does).
set -euo pipefail
cd "$(dirname "$0")/.."

mode=${1:-}
ctx=${KUBE_CONTEXT:-k3d-localdev}
ns=${TILT_NAMESPACE:-tilt-$USER}
profile=${AWS_PROFILE:?set AWS_PROFILE}
api_secret=travel-agent-api-aws-dev
langgraph_secret=travel-agent-langgraph-aws-dev

k() { kubectl --context "$ctx" -n "$ns" "$@"; }

umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

write_secret() {
  local name=$1 file=$2
  k create secret generic "$name" --from-env-file="$file" --dry-run=client -o yaml |
    k label --local -f - app.kubernetes.io/instance=travel-agent -o yaml |
    k apply -f - >/dev/null
  echo "Wrote $name ($(cut -d= -f1 "$file" | paste -sd, -))"
}

role_credentials() {
  aws configure export-credentials --profile "$profile" --format env-no-export |
    grep -E '^AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)=' >"$1"
}

expiry() {
  aws configure export-credentials --profile "$profile" --format process |
    sed -n 's/.*"Expiration": *"\([^"]*\)".*/\1/p'
}

restart() {
  for d in travel-agent-api travel-agent-langgraph; do
    k rollout restart "deployment/$d" >/dev/null 2>&1 && echo "Restarted $d" || echo "No $d to restart"
  done
}

case "$mode" in
  key | role)
    role_credentials "$tmp/api.env"
    if [[ $mode == key ]]; then
      key=$(AWS_PROFILE="$profile" NODE_NO_WARNINGS=1 node scripts/bedrock-short-term-key.mjs)
      [[ -n $key ]] || { echo "No Bedrock key was generated; the Secrets are unchanged." >&2; exit 1; }
      printf 'LANGGRAPH_BEDROCK_API_KEY=%s\n' "$key" >"$tmp/langgraph.env"
    else
      cp "$tmp/api.env" "$tmp/langgraph.env"
    fi
    write_secret "$api_secret" "$tmp/api.env"
    write_secret "$langgraph_secret" "$tmp/langgraph.env"
    restart
    echo "Credentials expire at $(expiry); a key expires then too, or after 12 hours if sooner."
    ;;
  delete)
    k delete secret "$api_secret" "$langgraph_secret" --ignore-not-found
    ;;
  *)
    echo "usage: $0 key|role|delete" >&2
    exit 2
    ;;
esac
