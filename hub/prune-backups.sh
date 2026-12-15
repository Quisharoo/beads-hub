#!/usr/bin/env bash
# One owner of Beads snapshot retention; backup.sh calls it after each backup.
# Keeps the newest 3 snapshots, so a restore point always exists, and the
# newest snapshot of each of the last 7 UTC days. Every deploy takes a backup,
# so a busy day makes many snapshots; an age cutoff alone kept them all.
# Off-host copies (the NAS pull) hold the longer history.
set -euo pipefail
base=${1:?usage: prune-backups.sh <backups dir> [today as YYYYMMDD]}
today=${2:-$(date -u +%Y%m%d)}
keep_newest=3
keep_days=7
[[ $today =~ ^[0-9]{8}$ ]] || { echo "today must be YYYYMMDD, got '$today'" >&2; exit 2; }
# GNU date on the hub; BSD date when the tests run on a Mac (hub-3q9r5).
cutoff=$(date -u -d "${today:0:4}-${today:4:2}-${today:6:2} - $((keep_days - 1)) days" +%Y%m%d 2>/dev/null ||
  date -u -j -v-"$((keep_days - 1))"d -f %Y%m%d "$today" +%Y%m%d)

# Only published snapshots carry a UTC name; .pending.* and anything else stay.
shopt -s nullglob
names=()
for dir in "$base"/????????T??????Z; do
  [[ -d $dir ]] && names+=("${dir##*/}")
done

declare -A seen=()
pruned=0
# The glob sorts oldest first, so walk from the newest.
for ((i = ${#names[@]} - 1, rank = 0; i >= 0; i--, rank++)); do
  name=${names[i]}
  day=${name:0:8}
  keep=0
  (( rank < keep_newest )) && keep=1
  # The first snapshot met for a day is that day's newest.
  if [[ -z ${seen[$day]:-} && ! $day < $cutoff ]]; then keep=1; fi
  seen[$day]=1
  if (( ! keep )); then
    rm -rf -- "${base:?}/$name"
    pruned=$((pruned + 1))
  fi
done
echo "Kept $(( ${#names[@]} - pruned )) Beads snapshots, pruned $pruned."
