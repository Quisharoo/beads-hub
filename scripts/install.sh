#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
host=HUB_HOST_PLACEHOLDER
bin="$HOME/.local/bin"
config="$HOME/.config/beads-hub"
client="$HOME/.local/share/beads-hub/client"
install -d -m 700 "$config" "$client"
mkdir -p "$bin"
stage=$(mktemp -d "$config/.connect.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
scripts=$stage
# INSTALL_BINARY

# Keep existing workers on their private endpoint when it is reachable.
endpoint=$host
files=("$config"/*.gateway.token)
if (( ${#files[@]} > 1 )); then
  echo 'Multiple gateway tokens. Keep only the intended machine credential in the hub config directory.' >&2
  exit 1
fi
pending="$config/enrolling.token"
if [[ -f ${files[0]} ]]; then
  token_file=${files[0]}
  if grep -Fq "https://$host:10000" "$client/.beads/http_target.json" 2>/dev/null &&
    curl -qsS --max-time 4 "https://$host:10000/identity" >/dev/null 2>&1; then
    endpoint=$host:10000
  fi
else
  token_file=$pending
  if [[ ! -f $pending ]]; then
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$stage/key"
    printf '\n' >> "$stage/key"
    ln "$stage/key" "$pending"
  fi
fi
token=$(cat "$token_file")
[[ $token =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid local gateway credential' >&2; exit 1; }
authenticated() {
  printf 'Authorization: Bearer %s\n' "$token" | curl -qsS --max-time 15 -H @- "$@"
}
identify() {
  status=$(authenticated -o "$stage/identity" -w '%{http_code}' "https://$endpoint/identity")
}
identify
if [[ $status == 401 && $token_file == "$pending" ]]; then
  if command -v sha256sum >/dev/null; then check=(sha256sum); else check=(shasum -a 256); fi
  digest=$(printf %s "$token" | "${check[@]}" | cut -d' ' -f1)
  link=$(curl -qfsS --max-time 15 --data-binary "$digest" "https://$host/enroll")
  printf 'Owner approval (10 minutes): %s\nMatch code: %.12s\n' "$link" "$digest" >&2
  until_time=$((SECONDS+600))
  while [[ $status == 401 && $SECONDS -lt $until_time ]]; do
    sleep 4
    identify
  done
fi
if [[ $status != 200 ]]; then
  echo "Hub identity failed (HTTP $status). Check owner approval or revocation before retrying." >&2
  exit 1
fi
read -r name project_id _ <<< "$(cat "$stage/identity")"
[[ $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$ && -n $project_id ]]
if [[ $token_file == "$pending" ]]; then
  token_file="$config/$name.gateway.token"
  mv "$pending" "$token_file"
fi
for file in beads-attribution.py beads-agent-setup.js beads-task-hook beads-close-merged; do
  authenticated -f "https://$host/client/$file" -o "$stage/$file"
done
# INSTALL_WRAPPER
