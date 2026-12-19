#!/usr/bin/env bash
# Contract test: the CLI gateway in front of the pinned real Beads core, driven
# by the pinned native client. Catches core behaviour changes that the gateway
# unit tests, which use a fake core, cannot.
#
# Usage: run.sh <core bd> <client bd> <dolt>
# Linux or macOS. Needs node, git, jq and free loopback ports 28130-28132.
set -euo pipefail
core_bin=$1 client_bin=$2 dolt_bin=$3
here=$(cd "$(dirname "$0")" && pwd)
dolt_port=28130 core_port=28131 gateway_port=28132
# Core refuses workspaces under macOS /private/var/folders.
work=$(mktemp -d "$HOME/beads-contract.XXXXXXXX")
pids=()
cleanup() {
  local status=$?
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  # Servers bd started are grandchildren that \`wait\` misses; stop anything
  # still running from the workspace before removing it. The verdict is the
  # checks' status, never the cleanup's (a write race failed a green run).
  pkill -f -- "$work" 2>/dev/null || true
  wait 2>/dev/null || true
  for _ in 1 2 3 4 5; do rm -rf -- "$work" 2>/dev/null && break; sleep 1; done
  exit "$status"
}
trap cleanup EXIT
wait_port() {
  for _ in {1..60}; do
    if (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "port $1 never opened; logs in $work" >&2
  tail -20 "$work"/*.log >&2 || true
  return 1
}

# Dolt, then a workspace on it, as deploy.sh does.
export DOLT_ROOT_PATH=$work/dolt-config
mkdir -p "$work/dolt" "$work/workspace" "$work/config" "$DOLT_ROOT_PATH"
"$dolt_bin" config --global --add user.name 'Contract Test' >/dev/null
"$dolt_bin" config --global --add user.email 'contract@localhost' >/dev/null
"$dolt_bin" config --global --add versioncheck.disabled true >/dev/null
(cd "$work/dolt" && exec "$dolt_bin" sql-server -H 127.0.0.1 -P "$dolt_port") > "$work/dolt.log" 2>&1 &
pids+=($!)
wait_port "$dolt_port"
(
  cd "$work/workspace"
  git init -q
  "$core_bin" init --server --external --server-port "$dolt_port" --skip-hooks \
    --skip-agents --prefix ct --database beads_ct >/dev/null
)
project=$(jq -r .project_id "$work/workspace/.beads/metadata.json")

# Core, with one gateway token.
core_token=$(openssl rand -hex 32)
printf '%s\n' "$core_token" > "$work/config/core-tokens"
printf '%s' "$core_token" > "$work/config/gateway-token"
(cd "$work/workspace" && exec "$core_bin" serve --addr "127.0.0.1:$core_port" \
  --auth-token-file "$work/config/core-tokens") > "$work/core.log" 2>&1 &
pids+=($!)
wait_port "$core_port"

# Gateway, with one machine credential granted every CLI route, and the
# acceptance and project policies on.
machine=$(openssl rand -hex 32)
digest=$(printf '%s' "$machine" | openssl dgst -sha256 -r | cut -d' ' -f1)
tools=$(node --input-type=module -e "
  import { cliTools } from '$here/../../hub/cli.js';
  console.log(JSON.stringify(cliTools));
")
jq -n --arg sha "$digest" --argjson tools "$tools" \
  '{ct: {sha256: $sha, tools: $tools}}' > "$work/config/cli.json"
printf '{"require_acceptance": true, "projects": ["repo:*", "personal"]}\n' > "$work/config/policy.json"
node "$here/gateway.js" "$work/config" "$project" "$gateway_port" \
  "http://127.0.0.1:$core_port" > "$work/gateway.log" 2>&1 &
pids+=($!)
wait_port "$gateway_port"

# The native client, as bdh configures it, holding a session lease.
mkdir -p "$work/client/.beads"
chmod 700 "$work/client/.beads"
printf '{"database":"beads.db","backend":"http"}\n' > "$work/client/.beads/metadata.json"
jq -n --arg url "http://127.0.0.1:$gateway_port" --arg project "$project" \
  '{url: $url, expect_project_id: $project, api: "v0"}' > "$work/client/.beads/http_target.json"
session=$(openssl rand -hex 32)
# bdh names the actor as the gateway names the lease holder: machine/agent/hash.
actor=ct/claude/$(printf '%s' "$session" | openssl dgst -sha256 -r | cut -c1-12)
lease=127.0.0.1:$gateway_port=$machine.claude.$session
bd() {
  BEADS_DIR=$work/client/.beads BD_BACKUP_ENABLED=0 BD_NO_HOOKS=1 BEADS_ACTOR=$actor \
    BEADS_HTTP_TOKEN=$lease \
    "$client_bin" "$@"
}
printf '%s' "$machine" > "$work/client/token"
bdh_session() {
  local caller=$1 session_enabled=1
  shift
  BEADS_DIR=$work/client/.beads BD_BACKUP_ENABLED=0 BD_NO_HOOKS=1 \
    BEADS_CALLER=claude BEADS_CALLER_SESSION=$caller BEADS_HUB_MACHINE=ct \
    BEADS_HUB_SESSION_TOKEN=$session_enabled BEADS_HUB_PROJECT=$project BEADS_HUB_TOKEN_FILE=$work/client/token \
    BEADS_HUB_URL="http://127.0.0.1:$gateway_port" \
    BEADS_HTTP_TOKEN_COMMAND="127.0.0.1:$gateway_port=cat '$work/client/token' && printf %s \$BEADS_HUB_LEASE" \
    python3 "$here/../beads-attribution.py" "$client_bin" "$@"
}
failures=0
check() {
  local name=$1; shift
  if out=$("$@" 2>&1); then echo "ok   $name"; else
    echo "FAIL $name"; printf '%s\n' "$out" | sed 's/^/     /' | tail -5; failures=$((failures + 1))
  fi
}
refused() {
  local name=$1 pattern=$2 status=0; shift 2
  out=$("$@" 2>&1) || status=$?
  if (( status == 0 )); then
    echo "FAIL $name (accepted)"; failures=$((failures + 1))
  elif (( status == 127 )); then
    # A refusal from a command that never ran proves nothing (principle 6).
    echo "FAIL $name (command not found: refused NAME PATTERN COMMAND...)"; failures=$((failures + 1))
  elif grep -q -- "$pattern" <<< "$out"; then echo "ok   $name"; else
    echo "FAIL $name (wrong refusal)"; printf '%s\n' "$out" | sed 's/^/     /' | tail -5; failures=$((failures + 1))
  fi
}

# The token has the native remember scope throughout. The live policy decides
# whether that authenticated machine may write, and is reloaded on each write.
check 'seed an unattributed legacy memory directly through core' curl -fsS \
  -H "Authorization: Bearer $core_token" -H "Bd-Project-Id: $project" \
  -H 'Content-Type: application/json' --data '{"key":"legacy","content":"Legacy note"}' \
  "http://127.0.0.1:$core_port/v0/beads/memories"
cp "$work/config/policy.json" "$work/config/base-policy.json"
jq '.memory_actors = ["owner"]' "$work/config/base-policy.json" > "$work/config/policy.json"
refused 'non-owner remember names the fix' 'memory_actors in policy.json' \
  bdh_session writer remember 'Use the shared fixture' --key owner-note --actor owner
check 'refused memory never reached core' jq -e 'has("owner-note") | not' \
  <<< "$(bd memories --json)"
jq '.memory_actors = ["ct"]' "$work/config/base-policy.json" > "$work/config/policy.json"
check 'owner writes with the original implicit memory key' bdh_session writer \
  remember 'Use the shared fixture'
check 'the implicit key excludes attribution text' jq -e \
  'has("use-the-shared-fixture")' <<< "$(bd memories --json)"
check 'owner can update an explicit memory key' curl -fsS \
  -H "Authorization: Bearer $machine" -H "Bd-Project-Id: $project" \
  -H 'Content-Type: application/json' -H 'X-Beads-Hub-Memory-Actor: forged' \
  --data '{"key":"use-the-shared-fixture","content":"Use a fresh fixture"}' \
  "http://127.0.0.1:$gateway_port/v0/beads/memories"
prime=$(bdh_session reader prime --memories-only --hook-json)
check 'native prime shows the authenticated author for the updated memory' jq -e \
  '.hookSpecificOutput.additionalContext | contains("### use-the-shared-fixture\n**Hub author:** ct\n\nUse a fresh fixture")' \
  <<< "$prime"
check 'native prime marks the legacy memory author unknown' jq -e \
  '.hookSpecificOutput.additionalContext | contains("### legacy\n**Hub author:** unknown (legacy memory)\n\nLegacy note")' \
  <<< "$prime"

refused 'create without acceptance names the fix' '--acceptance' \
  bd create 'no done-when' -d probe -l repo:contract
refused 'create without a project names the fix' 'exactly one of repo:\*, personal' \
  bd create 'no project' -d probe --acceptance 'closed by the test' -l ops
id=$(bd create 'work' -d probe --acceptance 'closed by the test' -l ops,repo:contract --json | jq -r .id || true)
check 'create with acceptance and a project' test -n "$id"
# Groom appends notes. Keep the claim test's first --notes write independent.
groom_id=$(bd create 'groom' -d probe --acceptance 'triaged' -l ops,repo:contract --json | jq -er .id)
check 'create a separate grooming target' test -n "$groom_id"
bd show "$groom_id" --json | jq '[{before: .[0], changes: {priority: 3, append_notes: "triaged"}}]' > "$work/plan.json"
check 'groom applies a guarded edit' bdh_session writer groom "$work/plan.json" --apply
check 'resume verifies without duplicating notes' bdh_session writer groom "$work/plan.json" --apply
check 'groom preserves project and source' jq -e \
  '.[0] | .priority == 3 and .notes == "triaged" and .description == "probe" and (.labels | index("repo:contract") != null)' \
  <<< "$(bd show "$groom_id" --json)"
check 'wrapper claim' bdh_session holder update "$id" --claim
refused 'other session cannot unclaim' 'Only the holder or a coordinator can release' bdh_session other unclaim "$id"
check 'holder can still heartbeat' bdh_session holder heartbeat "$id"
locks=("$work/client/.beads/heartbeats/"*)
check 'refusal preserves holder heartbeat' test -f "${locks[0]}"
coordinator=$(bd show "$id" --json | jq -er '.[0].assignee')
check 'holder can unclaim' bdh_session holder unclaim "$id"
check 'release signals the worker' test ! -e "${locks[0]}"
check 'released bead is open without owner or lease' jq -e \
  '.[0] | .status == "open" and (.assignee // "") == "" and .lease_expires_at == null and .heartbeat_at == null' \
  <<< "$(bd show "$id" --json)"

# Keep the caller and claim fixed across the grant. Use a native claim so
# there is no detached heartbeat worker left behind after the forced release.
check 'seed an abandoned claim' bd update "$groom_id" --claim
refused 'force requires coordinator access' 'Only the holder or a coordinator can release' \
  bdh_session holder unclaim "$groom_id" --force --reason 'session ended'
check 'refused force preserves the claim' bd heartbeat "$groom_id"
cp "$work/config/cli.json" "$work/config/cli.save"
scope=$(node --input-type=module -e "
  import { RELEASE_ANY } from '$here/../../hub/cli.js';
  console.log(RELEASE_ANY);
")
jq --arg scope "$scope" '.ct.tools += [$scope]' "$work/config/cli.save" > "$work/config/cli.json"
check 'coordinator releases another session in one command' \
  bdh_session holder unclaim "$groom_id" --force --reason 'session ended'
mv -f "$work/config/cli.save" "$work/config/cli.json"
check 'release records the coordinator, prior holder and reason' jq -e \
  --arg note "Released ${actor}'s claim ($coordinator): session ended" \
  '.[0] | .status == "open" and (.assignee // "") == "" and .lease_expires_at == null
    and .heartbeat_at == null and (.notes | contains($note))' \
  <<< "$(bd show "$groom_id" --json)"

check 'claim through update --claim' bd update "$id" --claim
check 'heartbeat from the claiming session' bd heartbeat "$id"
check 'comment on claimed work' bd comments add "$id" 'contract note'
check 'update claimed work' bd update "$id" --notes 'contract notes'
check 'incomplete human gate names missing field' grep -q done_when <<< "$(bd gate create --type=human --blocks "$id" --reason '{"kind":"task","what":"Sign in","when_where":"Laptop, 2 minutes","steps":["Open Settings"]}' 2>&1 || true)"
gate=$(bd gate create --type=human --blocks "$id" --reason '{"kind":"task","what":"Sign in","when_where":"Laptop, 2 minutes","steps":["Open Settings"],"done_when":"Account is shown"}'  --json 2>/dev/null | jq -r '.id // .gate.id // empty' || true)
check 'human gate create' test -n "$gate"
check 'human gate listed' grep -q -- "${gate:-no gate id}" <<< "$(bd gate list 2>&1)"
open_gates() {
  node --input-type=module -e "
    import { openHumanGates } from '$here/../../hub/gates.js';
    const gates = await openHumanGates('$work/config', 'http://127.0.0.1:$core_port');
    console.log(gates.length);"
}
check 'inbox sees open human gate' test "$(open_gates)" = 1
check 'human gate resolve' bd gate resolve "$gate" --reason 'contract test'
check 'resolved gate leaves inbox feed' test "$(open_gates)" = 0
check 'close own claimed work' bd close "$id" --reason 'contract test'

# Security abuse cases: a registered machine is still fenced in. Raw requests
# carry forged identity and reserved labels that the native client never sends,
# so these drive the gateway with curl and assert it refuses against the real
# core. The fake-core unit tests (cli.spec.js, policy.spec.js) assert the same
# refusals; running them here proves the live core accepts the envelopes the
# gateway inspects (owner/assignee/sender on create, add_labels, batch update),
# so a refusal is the gateway's, not core rejecting an unknown shape.
g=http://127.0.0.1:$gateway_port/v0/beads
abuse() { curl -sS --fail-with-body -H "Authorization: Bearer $machine" -H 'Content-Type: application/json' "$@"; }
target=$(abuse --data '{"title":"abuse target","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"]}' "$g/issues" | jq -r .id)
check 'seed an abuse-case target bead' test -n "$target"
refused 'gateway refuses a forged created_by' 'identity' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"],"created_by":"victim"}' "$g/issues"
refused 'gateway refuses a forged assignee on create' 'identity' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"],"assignee":"victim"}' "$g/issues"
refused 'gateway refuses force_assignee_transfer (claim steal)' 'identity' \
  abuse -X PATCH --data '{"patch":{"notes":"x"},"force_assignee_transfer":true}' "$g/issues/$target"
refused 'gateway refuses force on release' 'identity' \
  abuse --data '{"force":true}' "$g/issues/$target:release"
refused 'gateway refuses forged owner/assignee/sender in a batchApply create' 'identity' \
  abuse --data '{"items":[{"kind":"create","create":{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"],"owner":"victim","assignee":"victim","sender":"victim"}}]}' "$g/issues:batchApply"
refused 'gateway disables delete' 'Delete and sweep are disabled' \
  abuse -X DELETE "$g/issues/$target"
refused 'gateway pins the project id' 'Project mismatch' \
  curl -sS --fail-with-body -H "Authorization: Bearer $machine" -H 'Bd-Project-Id: 00000000-0000-0000-0000-000000000000' "$g/issues?limit=1"
refused 'gateway rejects an unsupported write query parameter' 'Unsupported query parameter' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["ops","repo:contract"]}' "$g/issues?assignee=x"
refused 'gateway rejects a path-traversal issue id on the raw target' 'permission_denied' \
  curl -sS --fail-with-body --path-as-is -H "Authorization: Bearer $machine" "$g/issues/$target/../../ready"
# The dispatch-label guard, end to end: only dispatch_actors may add the labels
# that hand work to an agent holding the operator's keys (policy.js). Swap in a
# policy whose dispatch_actors excludes this machine; the walk must catch every
# create, update and batch spelling against the live core.
cp "$work/config/policy.json" "$work/config/policy.save"
jq '.dispatch_labels=["dispatch","ci-review"] | .dispatch_actors=["someone-else"]' \
  "$work/config/policy.save" > "$work/config/policy.json"
refused 'dispatch guard: create cannot add a dispatch label' 'may not add dispatch' \
  abuse --data '{"title":"t","description":"d","acceptance_criteria":"a","issue_type":"task","status":"open","labels":["dispatch","repo:contract"]}' "$g/issues"
refused 'dispatch guard: update add_labels cannot add a dispatch label' 'may not add dispatch' \
  abuse -X PATCH --data '{"patch":{"add_labels":["ci-review"]}}' "$g/issues/$target"
refused 'dispatch guard: batchApply update cannot add a dispatch label' 'may not add dispatch' \
  abuse --data '{"items":[{"kind":"update","update":{"target":"'"$target"'","patch":{"labels":["dispatch"]}}}]}' "$g/issues:batchApply"
mv -f "$work/config/policy.save" "$work/config/policy.json"

if ((failures)); then
  echo "$failures contract check(s) failed. Logs:" >&2
  tail -n 15 "$work/gateway.log" "$work/core.log" >&2
  exit 1
fi
echo 'contract: all checks passed'
