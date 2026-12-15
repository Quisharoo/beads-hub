#!/bin/zsh -l
# Run a script exactly as it is on origin/main, so a merged change is live on the
# next run with no copy step and no checkout to keep pulled (one owner: main).
# Usage: run-latest.sh <repo checkout> <path in repo> [args...]
set -eu
repo=$1 job=$2
shift 2
git -C "$repo" fetch -q origin main
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
script="$dir/$(basename "$job")"
git -C "$repo" show "origin/main:$job" > "$script"
chmod 700 "$script"
"$script" "$@"
