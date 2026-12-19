#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$1"
home=${BEADS_HOME_SPACE:-household}
case "$2" in cli|automation|"$home") file=$2.json ;; *) exit 2 ;; esac
exec 9>"$file.lock"
flock -w 5 9
[[ $(sha256sum "$file" | cut -d' ' -f1) == "$4" ]]
stage=$(mktemp .revoke.XXXXXXXX)
trap 'rm -f -- "$stage"' EXIT
jq -e --arg actor "$3" 'if has($actor) then del(.[$actor]) else error("missing") end' "$file" > "$stage"
mv -f -- "$stage" "$file"
