#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
name=${1:-}
[[ $# == 1 && $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$ ]] || { echo "Usage: $0 <client-name>" >&2; exit 2; }
bin="$HOME/.local/bin"
config="$HOME/.config/beads-hub"
client="$HOME/.local/share/beads-hub/client"
install -d -m 700 "$config" "$client"
mkdir -p "$bin"

host=${BEADS_HUB_HOST:-}
if [[ -z $host && -s $config/host ]]; then
  host=$(cat "$config/host")
fi
if [[ -z $host ]]; then
  read -rp 'Beads hub Tailscale hostname: ' host
fi
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || { echo "Expected a hostname without a scheme or port" >&2; exit 2; }
if [[ -z ${BEADS_HUB_HOST:-} && ! -s $config/host ]]; then
  printf '%s\n' "$host" > "$config/host"
fi

stage=$(mktemp -d "$config/.connect.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
version=$(cd "$client" && "$bin/bd-hub" --version 2>/dev/null) || version=
if [[ ! $version =~ ^bd\ version\ 1\.4\.0-rc\.4([[:space:]]|$) ]]; then
  # SHA-256 digests from the official v1.4.0-rc.4 release assets.
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) platform=darwin_arm64; check=(shasum -a 256); sha=1948043516832458f8cb06203acde618a7966c0f61176b2d4352e5b3dd5c3365 ;;
    Linux-x86_64) platform=linux_amd64; check=(sha256sum); sha=d4b7634583c533d88f23a56b155bda53b9fe0d975973cd278c1d7ea9863478e6 ;;
    *) echo "Supported platforms are darwin-arm64 and linux-amd64" >&2; exit 1 ;;
  esac
  archive="beads_1.4.0-rc.4_${platform}.tar.gz"
  curl -fsSL "https://github.com/gastownhall/beads/releases/download/v1.4.0-rc.4/$archive" -o "$stage/$archive"
  (cd "$stage" && printf '%s  %s\n' "$sha" "$archive" | "${check[@]}" -c - && tar -xzf "$archive" bd)
  install -m 755 "$stage/bd" "$bin/bd-hub"
fi

# Use the local registry or an explicit SSH destination.
hub=(env)
if [[ ! -f $config/core-tokens ]]; then
  target=${BEADS_HUB_SSH_TARGET:?Set BEADS_HUB_SSH_TARGET to the hub SSH destination}
  hub=(ssh -o BatchMode=yes -- "$target")
fi
# Only the digest crosses SSH. Reconnects retain any narrower operator scope.
token_file="$config/$name.gateway.token"
if [[ ! -e $token_file ]]; then
  openssl rand -hex 32 > "$stage/token"
  ln "$stage/token" "$token_file"
fi
chmod 600 "$token_file"
[[ $(cat "$token_file") =~ ^[0-9a-f]{64}$ ]]
digest=$(tr -d '\n' < "$token_file" | openssl dgst -sha256 -r | cut -d' ' -f1)
project_id=$("${hub[@]}" bash -s -- "$name" "$digest" <<'HUB'
set +x
set -euo pipefail
umask 077
config="$HOME/.config/beads-hub"
project_id=$(jq -er '.project_id | strings | select(length > 0)' "$HOME/.local/state/beads-hub/workspace/.beads/metadata.json")
exec 9>"$config/cli.json.lock"
flock -x 9
registry="$config/cli.json"
[[ -e $registry ]] || echo '{}' > "$registry"
stage=$(mktemp "$config/.cli.XXXXXXXX")
trap 'rm -f -- "$stage"' EXIT
scope="context ready.list ready.count stats.get issues.list issues.query issues.count issues.get issues.related dependencies.list dependencies.count dependencies.blocking dependencies.tree dependencies.cycles config.list config.get memories.list memories.get events.list events.watch memories.remember issues.create issues.update issues.addComment issues.claim issues.heartbeat issues.release issues.close issues.reopen issues.casMetadata issues.claimNext issues.batchClose issues.batchCreate issues.batchApply dependencies.add dependencies.remove"
jq -e --arg name "$1" --arg digest "$2" --arg scope "$scope" '
  if type != "object" then error("Invalid CLI registry")
  elif has($name) and .[$name].sha256 != $digest then error("Name already registered. Revoke before replacing a client.")
  else .[$name] //= {sha256:$digest,tools:($scope | split(" "))} end
' "$registry" > "$stage"
mv -f -- "$stage" "$registry"
printf '%s\n' "$project_id"
HUB
)

git -C "$client" init -q --template=
{
  printf '#!/usr/bin/env bash\nunset BEADS_HTTP_TOKEN\nexport BD_BACKUP_ENABLED=0\n'
  printf 'export BEADS_DIR=%q\nexport BEADS_ACTOR=%q\nexport BEADS_HTTP_TOKEN_COMMAND=%q\n' \
    "$client/.beads" "$name" "$host:10000=cat \"$token_file\""
  # The generated wrapper expands its own arguments at runtime.
  # shellcheck disable=SC2016
  printf 'case ${1:-} in\n  setup|agent-hook) exec node %q "$@" ;;\n' "$bin/beads-agent-setup.mjs"
  printf '  create|new|update|ready) exec python3 %q %q "$@" ;;\n' "$bin/beads-attribution.py" "$bin/bd-hub"
  printf '  prime) cd -- %q || exit ;;\nesac\n' "$client"
  printf 'exec %q "$@"\n' "$bin/bd-hub"
} > "$stage/bdh"
(cd "$client" && bash "$stage/bdh" connect "https://$host:10000" --expect-project-id "$project_id")
install -m 644 "$scripts/beads-agent-setup.js" "$bin/beads-agent-setup.mjs"
install -m 644 "$scripts/beads-attribution.py" "$bin/beads-attribution.py"
install -m 755 "$stage/bdh" "$bin/bdh"
install -m 755 "$scripts/beads-task-hook" "$scripts/beads-close-merged" "$bin/"
"$bin/bdh" ready
printf 'connected as %s\n' "$name"
