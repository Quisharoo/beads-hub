#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$1"
exec 9>cli.json.lock
flock -w 5 9
stage=$(mktemp .cli.XXXXXXXX)
trap 'rm -f -- "$stage"' EXIT
jq -e --arg actor "$2" --arg digest "$3" --argjson access "$4" '
  if type != "object" or any(keys[]; ascii_downcase == ($actor | ascii_downcase)) or ($actor | test("^oauth-"; "i")) or (($actor | test("^cloud-"; "i")) and $access.kind != "cloud") or any(.[]; .sha256 == $digest or .previous_sha256 == $digest)
  then error("Invalid registry or duplicate client")
  else .[$actor] = ($access + {sha256:$digest}) end
' cli.json > "$stage"
mv -f -- "$stage" cli.json
