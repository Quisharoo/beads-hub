#!/usr/bin/env bash
set +x
set -euo pipefail
unset BEADS_DB BEADS_HTTP_TOKEN
state="$HOME/.local/state/beads-hub/board-workspace"
cd "$state"
export BEADS_DIR="$state/.beads"
export BD_BACKUP_ENABLED=0
export BEADS_ACTOR=beads-board
export BEADS_HTTP_TOKEN_COMMAND='127.0.0.1:18131=cat "$HOME/.config/beads-hub/board-token"'
exec "$(dirname "${BASH_SOURCE[0]}")/../board/bin/bd" "$@"
