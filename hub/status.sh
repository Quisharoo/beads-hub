#!/usr/bin/env bash
set -uo pipefail
result=0
section() {
  printf '\n%s\n' "$1"
  shift
  "$@" || result=1
}
if [[ -n ${BEADS_DIR:-} ]] && jq -e '.backend == "http"' "$BEADS_DIR/metadata.json" >/dev/null 2>&1; then
  export BD_BACKUP_ENABLED=0
  bd_bin=${BD_BIN:-bd}
  section 'Beads in progress' "$bd_bin" list --status in_progress --limit 20
  section 'Beads ready' "$bd_bin" ready --limit 20
  section 'Beads blocked' "$bd_bin" list --status blocked --limit 20
else
  printf 'Beads hub client is disconnected. See docs/beads-hub.md.\n'
  result=1
fi
section 'Open PRs' gh pr list --state open --limit 15
section 'Recent merges' gh pr list --state merged --limit 8 --search 'sort:merged-desc'
exit "$result"
