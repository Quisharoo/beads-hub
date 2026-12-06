#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

config="$HOME/.config/beads-hub"
state="$HOME/.local/state/beads-hub"
board_workspace="$state/board-workspace"
project_id=$(jq -er '.project_id | select(type == "string" and length > 0)' \
  "$state/workspace/.beads/metadata.json")

(
  exec 8>"$config/core-tokens.lock"
  flock -x 8
  token_file="$config/board-token"
  if [[ ! -e $token_file ]]; then
    token_stage=$(mktemp "$config/.board-credential.XXXXXXXX")
    trap 'rm -f -- "$token_stage"' EXIT
    openssl rand -hex 32 > "$token_stage"
    mv -T "$token_stage" "$token_file"
  fi
  [[ -f $token_file && ! -L $token_file && -O $token_file &&
     $(stat -c %a "$token_file") == 600 ]]
  grep -Eq '^[0-9a-f]{64}$' "$token_file"
  [[ $(wc -l < "$token_file") == 1 ]]
  if ! grep -Fqx -f "$token_file" "$config/core-tokens"; then
    registry_stage=$(mktemp "$config/.core-registry.XXXXXXXX")
    trap 'rm -f -- "$registry_stage"' EXIT
    cat "$config/core-tokens" > "$registry_stage"
    if [[ -s $registry_stage && -n $(tail -c 1 "$registry_stage") ]]; then
      printf '\n' >> "$registry_stage"
    fi
    cat "$token_file" >> "$registry_stage"
    mv -T "$registry_stage" "$config/core-tokens"
  fi
)

install -d -m 700 "$board_workspace"
client="$(dirname "${BASH_SOURCE[0]}")/board-client.sh"
for attempt in {1..10}; do
  if "$client" connect http://127.0.0.1:18131 --expect-project-id "$project_id" &&
     "$client" list --json --limit 1 >/dev/null; then
    exit 0
  fi
  sleep 1
done
echo 'The board client could not connect to the pinned hub project.' >&2
exit 1
