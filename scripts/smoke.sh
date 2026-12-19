#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) that the key works. With the address of the
# bundled stand-in for GitHub and npm, also the main flow: add a repository and a package, name the companies behind the
# activity, label a new issue, remove a person and build the weekly report.
# Usage: scripts/smoke.sh <base-url> [api-key] [fake-sources-url]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key] [fake-sources-url]}"
KEY="${2:-}"
FAKE="${3:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
[ "$(status "$BASE/v1/accounts")" = 401 ] || fail "accounts were served without a key"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  post() { curl -sf -X POST "$BASE$1" "${AUTH[@]}" -d "$2"; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  wait_for() { for _ in $(seq 1 60); do get "$1" | grep -Eq "$2" && return 0; sleep 1; done; fail "$3: $(get "$1" | head -c 2000)"; }
  get /v1/accounts | grep -q '"total":' || fail "account list"

  if [ -n "$FAKE" ]; then
    LOGIN="smoke-$RANDOM$RANDOM"
    ADD='{"kind":"github","name":"quill-demo/quill"}'
    FIRST=$(post /v1/sources "$ADD") || fail "add a repository"
    [ "$(post /v1/sources "$ADD")" = "$FIRST" ] || fail "adding it again made a second one"
    post /v1/sources '{"kind":"npm","name":"@quill-demo/client"}' >/dev/null || fail "add a package"
    [ "$(status -X POST "$BASE/v1/sources" "${AUTH[@]}" -d '{"kind":"github","name":"quill-demo/nothing"}')" = 400 ] || fail "a repository that does not exist was added"
    wait_for /v1/accounts '"name":"Kestrel Robotics"[^}]*"intents":\[[^]]*"enterprise"' "companies not named or issues not labelled"
    ID=$(get /v1/accounts | grep -o '"id":[0-9]*,"name":"Kestrel Robotics"' | grep -o '[0-9]*' | head -1)
    [ -n "$ID" ] || fail "Kestrel Robotics is missing"

    curl -sf -X POST "$FAKE/demo/issue" -H "content-type: application/json" \
      -d "{\"login\":\"$LOGIN\",\"company\":\"@kestrel-demo\",\"title\":\"Smoke\",\"body\":\"We are evaluating this, says $LOGIN.\"}" >/dev/null || fail "fake issue"
    wait_for "/v1/accounts/$ID" "\"intent\":\"evaluating\"[^}]*says $LOGIN" "a new issue was not labelled"
    [ "$(status -X POST "$BASE/v1/removals" "${AUTH[@]}" -d "{\"login\":\"$LOGIN\"}")" = 204 ] || fail "remove a person"
    sleep 5 # longer than one sync, which must not bring them back
    get "/v1/accounts/$ID" | grep -q "$LOGIN" && fail "a removed person is still there"

    wait_for /v1/reports/weekly '"packages":\[\{"name":"@quill-demo/client","now":[1-9]' "no downloads in the report"
    get '/v1/reports/weekly?format=md' | grep -q '^# Week of' || fail "Markdown report"
  fi
fi
echo "smoke ok: $BASE"
