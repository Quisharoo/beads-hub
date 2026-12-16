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
# Only pass validated basenames to ls so a newline cannot become a separate
# deletion target. Stay inside releases and ignore symlinks and staging dirs.
cd -- "${root:?}/releases"
names=()
for name in *; do
  [[ $name =~ ^[0-9a-f]{40}$ && -d $name && ! -L $name ]] || continue
  names+=("$name")
done
(( ${#names[@]} )) || exit 0
newest_first=$(ls -1dt "${names[@]}")
kept=0
while IFS= read -r name; do
  if [[ $pinned == *" $name "* ]]; then continue; fi
  if (( kept < keep )) && [[ -f $name/.prepared ]]; then kept=$((kept + 1)); continue; fi
  rm -rf -- "$name"
done <<< "$newest_first"
