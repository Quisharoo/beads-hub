#!/usr/bin/env bash
# Usage: bash hub/local.sh STATE CORE_BD CLIENT_BD DOLT
# The contract harness sources the same startup functions with a disposable HOME.
set -euo pipefail
umask 077
hub=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
dolt_port=28130 core_port=28131 gateway_port=28132
pids=()

stop_local() {
  local pid
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  pids=()
}

wait_port() {
  local pid=$!
  pids+=("$pid")
  for _ in {1..60}; do
    kill -0 "$pid" 2>/dev/null || break
    if (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "Service failed on port $1. See logs in $work" >&2
  return 1
}

configure_client() {
  project=$(jq -er '.project_id | strings | select(length > 0)' "$work/workspace/.beads/metadata.json")
  node "$hub/local-client.js" "$work" "$name" "$project" "http://127.0.0.1:$gateway_port"
  (
    cd "$work/client"
    stage=$(mktemp .bdh.XXXXXXXX)
    {
      printf '#!/usr/bin/env bash\nset -eu\n'
      printf 'export BEADS_DIR=%q BEADS_HUB_MACHINE=%q BEADS_HUB_PROJECT=%q\n' "$work/client/.beads" "$name" "$project"
      printf 'export BEADS_HUB_URL=http://127.0.0.1:%s BEADS_HUB_TOKEN_FILE=%q\n' "$gateway_port" "$work/client/token"
      cat <<'WRAPPER'
unset BEADS_HTTP_TOKEN
export BD_BACKUP_ENABLED=0 BD_NO_HOOKS=1 BEADS_HUB_SESSION_TOKEN=1
export BEADS_HTTP_TOKEN_COMMAND="${BEADS_HUB_URL#http://}"'=cat "$BEADS_HUB_TOKEN_FILE" && printf %s "$BEADS_HUB_LEASE"'
WRAPPER
      printf 'exec python3 %q %q "$@"\n' "$hub/../scripts/beads-attribution.py" "$client_bin"
    } > "$stage"
    chmod 700 "$stage"
    mv "$stage" bdh
  )
}

start_local() {
  local port
  for port in "$dolt_port" "$core_port" "$gateway_port"; do
    if (echo > "/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      echo "Loopback port $port already occupied" >&2
      return 1
    fi
  done
  unset BEADS_DIR BEADS_DB BEADS_DOLT_PASSWORD BEADS_HTTP_TOKEN BEADS_HTTP_TOKEN_COMMAND XDG_CONFIG_HOME
  export HOME=$work/home DOLT_ROOT_PATH=$work/home/.local/state/beads-hub/dolt-config
  mkdir -p "$work/dolt" "$work/workspace" "$work/config" "$DOLT_ROOT_PATH" "$work/client/.beads"
  "$dolt_bin" config --global --add user.name 'Beads Hub Operator' >/dev/null
  "$dolt_bin" config --global --add user.email 'beads-hub@localhost' >/dev/null
  "$dolt_bin" config --global --add versioncheck.disabled true >/dev/null
  "$dolt_bin" config --global --add metrics.disabled true >/dev/null
  (cd "$work/dolt" && exec "$dolt_bin" sql-server -H 127.0.0.1 -P "$dolt_port") > "$work/dolt.log" 2>&1 &
  wait_port "$dolt_port"
  local root=(bash "$hub/dolt-root.sh" --local "$dolt_bin" "$dolt_port")
  "${root[@]}" ensure
  if [[ ! -f $work/workspace/.beads/metadata.json ]]; then
    [[ ! -e $work/client/.beads/http_target.json ]] || { echo 'Restore missing project metadata' >&2; return 1; }
    (
      cd "$work/workspace"
      git init -q --template=
      "${root[@]}" with-password "$client_bin" init --server --external --server-port "$dolt_port" \
        --skip-hooks --skip-agents --prefix "$name" --database "beads_$name" >/dev/null
    )
  fi
  configure_client
  (cd "$work/workspace" && exec "$core_bin" serve --addr "127.0.0.1:$core_port" \
    --auth-token-file "$work/config/core-tokens") > "$work/core.log" 2>&1 &
  wait_port "$core_port"
  node "$hub/local-gateway.js" "$work/config" "$project" "$gateway_port" \
    "http://127.0.0.1:$core_port" > "$work/gateway.log" 2>&1 &
  wait_port "$gateway_port"
  "$work/client/bdh" ready
}

prepare_local() {
  mkdir -p "$1"
  work=$(cd "$1" && pwd -P)
  [[ -O $work && $(stat -c %a "$work" 2>/dev/null || stat -f %Lp "$work") == 700 ]] ||
    { echo 'Use a dedicated private (0700) state directory' >&2; exit 1; }
  core_bin=$(realpath "$2")
  client_bin=$(realpath "$3")
  dolt_bin=$(realpath "$4")
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  [[ $# == 4 ]] || { echo 'Usage: bash hub/local.sh STATE CORE_BD CLIENT_BD DOLT' >&2; exit 2; }
  prepare_local "$@"
  name=hub
  trap stop_local EXIT
  trap 'exit 1' INT TERM
  start_local
  printf 'Local hub ready. Run %q ready\n' "$work/client/bdh"
  wait -n
  exit 1
fi
