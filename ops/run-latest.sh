#!/bin/zsh -l
# Run a script exactly as it is on origin/main, so a merged change is live on the
# next run with no copy step and no checkout to keep pulled (one owner: main).
# Usage: run-latest.sh <repo checkout> <path in repo> [args...]
set -eu
repo=$1 job=$2
shift 2
git -C "$repo" fetch -q origin main
dir=$(mktemp -d "${TMPDIR:-/tmp}/beads-job.XXXXXXXX")
trap 'rm -rf "$dir"' EXIT
script="$dir/$(basename "$job")"
git -C "$repo" show "origin/main:$job" > "$script"
chmod 700 "$script"
"$script" "$@"

# Only a successful fetch and job reach here. Keep heartbeat secrets out of
# launchd, process arguments and diagnostics. Older installs run without a map.
if [ -f "$HOME/.config/beads-hub/launchd-heartbeats.json" ]; then
  python3 - "$job" <<'PY'
import json
from pathlib import Path
import sys
import urllib.request

try:
    path = Path.home() / ".config/beads-hub/launchd-heartbeats.json"
    url = json.loads(path.read_text())[sys.argv[1]]
    if not url.startswith("https://"):
        raise ValueError()
    urllib.request.urlopen(url, timeout=10).close()
except Exception as error:
    # A missing ping alerts separately. Never retry completed work for it.
    print(f"Heartbeat failed for {sys.argv[1]}: {type(error).__name__}", file=sys.stderr)
PY
fi
