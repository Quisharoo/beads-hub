#!/usr/bin/env bash
set +x
set -euo pipefail
name=${1:-}
[[ $# == 1 && $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$ ]] || { echo "Usage: $0 <client-name>" >&2; exit 2; }
config="$HOME/.config/beads-hub"
hub=(env)
if [[ ! -f $config/core-tokens ]]; then
  target=${BEADS_HUB_SSH_TARGET:?Set BEADS_HUB_SSH_TARGET to the hub SSH destination}
  hub=(ssh -o BatchMode=yes -- "$target")
fi
"${hub[@]}" bash -s -- "$name" <<'HUB'
set +x
set -euo pipefail
umask 077
config="$HOME/.config/beads-hub"
exec 9>"$config/cli.json.lock"
flock -x 9
stage=$(mktemp "$config/.cli.XXXXXXXX")
trap 'rm -f -- "$stage"' EXIT
jq -e --arg name "$1" 'del(.[$name])' "$config/cli.json" > "$stage"
mv -f -- "$stage" "$config/cli.json"
HUB
rm -f -- "$config/$name.gateway.token"
# A hub operator can revoke a different machine. Keep their local client.
bin="$HOME/.local/bin"
if [[ -f $bin/bdh && ! -L $bin/bdh ]] &&
   grep -Fxq "export BEADS_HUB_MACHINE=$name" "$bin/bdh"; then
  if [[ $(readlink "$bin/dibs" || :) == bdh ]]; then
    rm -f -- "$bin/dibs"
  fi
  rm -f -- "$bin/bdh"
fi
