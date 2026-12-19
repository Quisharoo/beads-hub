# Bootstrap a loopback hub stack: Dolt, the core on it and the CLI gateway in
# front, as deploy.sh lays them out but without systemd or Tailscale. Sourced
# by run.sh (a fresh stack per contract run) and dev.sh (a lasting one).
#
#   stack_start <work dir> <core bd> <dolt> <dolt port> <core port> <gateway port>
#
# Reuses anything already under <work dir>, so a restart keeps the database,
# the project id and the credentials. Appends the servers' pids to `pids` and
# sets `project`, `core_token` and `machine` (the gateway credential, also in
# <work dir>/client/token, with <work dir>/client/.beads ready for the client).
# Needs node, git, jq and openssl.

stack_lib=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

wait_port() {
  for _ in {1..60}; do
    if (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "port $1 never opened; logs in ${2:-.}" >&2
  tail -20 "${2:-.}"/*.log >&2 || true
  return 1
}

port_free() {
  ! (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

stack_start() {
  local work=$1 core_bin=$2 dolt_bin=$3 dolt_port=$4 core_port=$5 gateway_port=$6
  local port
  for port in "$dolt_port" "$core_port" "$gateway_port"; do
    port_free "$port" || { echo "port $port is already in use" >&2; return 1; }
  done

  # The work dir holds the core and gateway credentials: owner-only.
  umask 077
  mkdir -p "$work"
  chmod -R go-rwx "$work"

  # Dolt, then a workspace on it.
  export DOLT_ROOT_PATH=$work/dolt-config
  mkdir -p "$work/dolt" "$work/workspace" "$work/config" "$DOLT_ROOT_PATH"
  if [[ ! -f $DOLT_ROOT_PATH/.dolt/config_global.json ]]; then
    "$dolt_bin" config --global --add user.name 'Hub Stack' >/dev/null
    "$dolt_bin" config --global --add user.email 'stack@localhost' >/dev/null
    "$dolt_bin" config --global --add versioncheck.disabled true >/dev/null
  fi
  (cd "$work/dolt" && exec "$dolt_bin" sql-server -H 127.0.0.1 -P "$dolt_port") >> "$work/dolt.log" 2>&1 &
  pids+=($!)
  wait_port "$dolt_port" "$work" || return 1
  if [[ ! -f $work/workspace/.beads/metadata.json ]]; then
    (
      cd "$work/workspace"
      git init -q
      "$core_bin" init --server --external --server-port "$dolt_port" --skip-hooks \
        --skip-agents --prefix ct --database beads_ct >/dev/null
    ) || return 1
  fi
  project=$(jq -r .project_id "$work/workspace/.beads/metadata.json")

  # Core, with one gateway token.
  if [[ ! -s $work/config/gateway-token ]]; then
    openssl rand -hex 32 > "$work/config/core-tokens"
    tr -d '\n' < "$work/config/core-tokens" > "$work/config/gateway-token"
  fi
  core_token=$(cat "$work/config/gateway-token")
  (cd "$work/workspace" && exec "$core_bin" serve --addr "127.0.0.1:$core_port" \
    --auth-token-file "$work/config/core-tokens") >> "$work/core.log" 2>&1 &
  pids+=($!)
  wait_port "$core_port" "$work" || return 1

  # Gateway, with one machine credential granted every CLI route, and the
  # acceptance and project policies on.
  mkdir -p "$work/client/.beads"
  chmod 700 "$work/client/.beads"
  if [[ ! -s $work/client/token ]]; then
    openssl rand -hex 32 | tr -d '\n' > "$work/client/token"
  fi
  machine=$(cat "$work/client/token")
  local digest tools
  digest=$(printf '%s' "$machine" | openssl dgst -sha256 -r | cut -d' ' -f1)
  tools=$(node --input-type=module -e "
    import { cliTools } from '$stack_lib/../../hub/cli.js';
    console.log(JSON.stringify(cliTools));
  ")
  jq -n --arg sha "$digest" --argjson tools "$tools" \
    '{ct: {sha256: $sha, tools: $tools}}' > "$work/config/cli.json"
  if [[ ! -f $work/config/policy.json ]]; then
    printf '{"require_acceptance": true, "projects": ["repo:*", "personal"]}\n' > "$work/config/policy.json"
  fi
  node "$stack_lib/gateway.js" "$work/config" "$project" "$gateway_port" \
    "http://127.0.0.1:$core_port" >> "$work/gateway.log" 2>&1 &
  pids+=($!)
  wait_port "$gateway_port" "$work" || return 1

  # The native client's workspace, as bdh configures it.
  printf '{"database":"beads.db","backend":"http"}\n' > "$work/client/.beads/metadata.json"
  jq -n --arg url "http://127.0.0.1:$gateway_port" --arg project "$project" \
    '{url: $url, expect_project_id: $project, api: "v0"}' > "$work/client/.beads/http_target.json"
}

# Stop the servers and anything bd started from the workspace (grandchildren
# that `wait` misses).
stack_stop() {
  local work=$1 pid
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  pkill -f -- "$work/" 2>/dev/null || true
  wait 2>/dev/null || true
  pids=()
}
