#!/usr/bin/env bash
# Let a registered machine use a custom space with its own bdh credential:
# `dibs --space <space> ...`. The grant names the space's tools (all of them
# unless listed) and takes effect on the next request, without a restart.
#
# Usage: grant-space.sh MACHINE SPACE [TOOL...]   grant, replacing any earlier grant
#        grant-space.sh --revoke MACHINE SPACE    remove the grant
set -euo pipefail
umask 077
config=${BEADS_CONFIG_DIR:-$HOME/.config/beads-hub}
state=${BEADS_STATE_DIR:-$HOME/.local/state/beads-hub}

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

revoke=
if [[ ${1:-} == --revoke ]]; then
  revoke=1
  shift
fi
(($# >= 2)) || fail 'Usage: grant-space.sh MACHINE SPACE [TOOL...] | grant-space.sh --revoke MACHINE SPACE'
machine=$1 space=$2
shift 2
[[ -z $revoke || $# == 0 ]] || fail '--revoke takes no tools.'
[[ $space =~ ^[a-z][a-z0-9]{1,19}$ ]] || fail "Invalid space name $space."
[[ $machine =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || fail "Invalid machine name $machine."
definition="$state/spaces/$space/space.json"
[[ -f $definition ]] ||
  fail "No space named $space. Spaces: $(cd "$state/spaces" 2>/dev/null && ls -d -- */ 2>/dev/null | tr -d / | tr '\n' ' ')"
available=$(jq -c '.tools' "$definition")
if (($#)); then
  tools=$(printf '%s\n' "$@" | jq -R . | jq -sc .)
  unknown=$(jq -nr --argjson want "$tools" --argjson have "$available" '$want - $have | join(" ")')
  [[ -z $unknown ]] || fail "$space has no tool: $unknown. Its tools: $(jq -r 'join(" ")' <<< "$available")"
else
  tools=$available
fi

cd -- "$config"
exec 9>cli.json.lock
flock -w 5 9
jq -e --arg machine "$machine" 'has($machine)' cli.json >/dev/null ||
  fail "No registered machine named $machine. Connect it first (scripts/connect-machine.sh)."
stage=$(mktemp .grant.XXXXXXXX)
trap 'rm -f -- "$stage"' EXIT
if [[ -n $revoke ]]; then
  jq --arg machine "$machine" --arg space "$space" \
    'del(.[$machine].grants[$space])' cli.json > "$stage"
else
  jq --arg machine "$machine" --arg space "$space" --argjson tools "$tools" \
    '.[$machine].grants = ((.[$machine].grants // {}) + {($space): $tools})' cli.json > "$stage"
fi
mv -f -- "$stage" cli.json
if [[ -n $revoke ]]; then
  echo "Revoked $machine from $space."
else
  echo "Granted $machine $space: $(jq -r 'join(" ")' <<< "$tools"). On $machine: dibs --space $space ready"
fi
