#!/bin/bash
# Keep the newest prepared releases so a rollback has a target; delete the rest.
# Each release is a full ~130 MB build and nothing removed them: 57 filled hel's
# disk to 96% and stopped backups (hub-9m9ud).
# Usage: prune-releases.sh <root> <keep> <sha to keep>...
set -euo pipefail
root=$1 keep=$2
shift 2
[[ $keep =~ ^[1-9][0-9]*$ ]] || { echo 'keep must be a positive count' >&2; exit 64; }
pinned=" "
for sha in "$@"; do pinned+="${sha##*/} "; done
kept=0
while IFS= read -r dir; do
  name=${dir##*/}
  [[ $name =~ ^[0-9a-f]{40}$ ]] || continue
  if [[ $pinned == *" $name "* ]]; then continue; fi
  if (( kept < keep )) && [[ -f $dir/.prepared ]]; then kept=$((kept + 1)); continue; fi
  rm -rf -- "$dir"
done < <(ls -1dt "$root"/releases/*/ 2>/dev/null | sed 's:/$::')  # newest first; skips .stage dirs
