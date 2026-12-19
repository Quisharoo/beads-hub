#!/usr/bin/env bash
# Let a registered machine release another holder's abandoned claim:
# `bdh unclaim <id> --force --reason "<why>"`. The release names the current
# holder, so core refuses it if the claim has moved, and records who released
# it. Give this only to machines the owner works from. Takes effect on the next
# request, without a restart.
#
# Usage: grant-release.sh MACHINE            grant
#        grant-release.sh --revoke MACHINE   remove the grant
set -euo pipefail
umask 077
config=${BEADS_CONFIG_DIR:-$HOME/.config/beads-hub}
# Keep in step with RELEASE_ANY in hub/cli.js.
scope=issues.release.any

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

revoke=
if [[ ${1:-} == --revoke ]]; then
  revoke=1
  shift
fi
(($# == 1)) || fail 'Usage: grant-release.sh MACHINE | grant-release.sh --revoke MACHINE'
machine=$1
[[ $machine =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "Invalid machine name $machine."

cd -- "$config"
exec 9>cli.json.lock
flock -w 5 9
jq -e --arg machine "$machine" 'has($machine)' cli.json >/dev/null ||
  fail "No registered machine named $machine. Connect it first (scripts/connect-machine.sh)."
stage=$(mktemp .grant.XXXXXXXX)
trap 'rm -f -- "$stage"' EXIT
if [[ -n $revoke ]]; then
  jq --arg machine "$machine" --arg scope "$scope" \
    '.[$machine].tools -= [$scope]' cli.json > "$stage"
else
  # Releasing is a write: the machine needs the release route itself too.
  jq -e --arg machine "$machine" '.[$machine].tools | index("issues.release")' cli.json >/dev/null ||
    fail "$machine has no issues.release scope, so it cannot release even its own claims."
  jq --arg machine "$machine" --arg scope "$scope" \
    '.[$machine].tools = ((.[$machine].tools - [$scope]) + [$scope])' cli.json > "$stage"
fi
mv -f -- "$stage" cli.json
if [[ -n $revoke ]]; then
  echo "Revoked claim release from $machine."
else
  echo "$machine can release abandoned claims. On $machine: bdh unclaim <id> --force --reason \"<why>\""
fi
