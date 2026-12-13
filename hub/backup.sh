#!/usr/bin/env bash
set -euo pipefail
export DOLT_ROOT_PATH="$HOME/.local/state/beads-hub/dolt-config"
base="$HOME/.local/share/beads-hub/backups"
install -d -m 700 "$base"
stage=$(mktemp -d "$base/.pending.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
"$HOME/services/beads-hub/bin/dolt" backup sync-url "file://$stage/snapshot"
if [[ -d ../beads_household ]]; then
  (cd ../beads_household && "$HOME/services/beads-hub/bin/dolt" backup sync-url "file://$stage/household")
fi
for database in ../beads_space_*; do
  [[ -d $database ]] || continue
  (cd "$database" && "$HOME/services/beads-hub/bin/dolt" backup sync-url "file://$stage/${database##*/}")
done
mv -T "$stage" "$base/$(date -u +%Y%m%dT%H%M%SZ)"
find "$base" -mindepth 1 -maxdepth 1 -type d -name '????????T??????Z' -mtime +30 -exec rm -rf -- {} +
