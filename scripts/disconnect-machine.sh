#!/usr/bin/env bash
set +x
set -euo pipefail
name=${1:-}
[[ $# == 1 && $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]*$ ]] || { echo "Usage: $0 <client-name>" >&2; exit 2; }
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
client_file="$config/clients/$1.token"
exec 9>"$config/core-tokens.lock"
flock -x 9
test -s "$client_file"
registry_stage=$(mktemp "$config/.core-tokens.XXXXXXXX")
trap 'rm -f -- "$registry_stage"' EXIT
awk 'NR == FNR { revoked[$0] = 1; next } !($0 in revoked)' "$client_file" "$config/core-tokens" > "$registry_stage"
grep -Fqx -f "$config/gateway-token" "$registry_stage"
mv -f -- "$registry_stage" "$config/core-tokens"
rm -- "$client_file"
HUB
rm -f -- "$config/$name.token"
