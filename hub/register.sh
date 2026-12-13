#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$1"
exec 9>cli.json.lock
flock -w 5 9
stage=$(mktemp .cli.XXXXXXXX)
trap 'rm -f -- "$stage"' EXIT
scope="context ready.list ready.count stats.get issues.list issues.query issues.count issues.get issues.related dependencies.list dependencies.count dependencies.blocking dependencies.tree dependencies.cycles config.list config.get memories.list memories.get events.list events.watch memories.remember issues.create issues.update issues.addComment issues.claim issues.heartbeat issues.release issues.close issues.reopen issues.casMetadata issues.claimNext issues.batchClose issues.batchCreate issues.batchApply dependencies.add dependencies.remove"
jq -e --arg actor "$2" --arg digest "$3" --arg scope "$scope" '
  if type != "object" or any(keys[]; ascii_downcase == ($actor | ascii_downcase)) or ($actor | test("^(cloud-|oauth-)"; "i")) or any(.[]; .sha256 == $digest or .previous_sha256 == $digest)
  then error("Invalid registry or duplicate client")
  else .[$actor] = {sha256:$digest,tools:($scope | split(" "))} end
' cli.json > "$stage"
mv -f -- "$stage" cli.json
