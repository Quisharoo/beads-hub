if command -v git >/dev/null; then git -C "$client" init -q --template=; fi
{
  printf '#!/usr/bin/env bash\nunset BEADS_HTTP_TOKEN\nexport BD_BACKUP_ENABLED=0\n'
  printf 'export BEADS_DIR=%q\nexport BEADS_HUB_MACHINE=%q\n' "$client/.beads" "$name"
  printf 'export BEADS_HUB_SESSION_TOKEN=1\nexport BEADS_HTTP_TOKEN_COMMAND=%q\n' \
    "$endpoint=tr -d '\\n' < \"$token_file\" && printf %s \"\${BEADS_HUB_LEASE:-}\""
  printf 'bin=%q\ntoken_file=%q\nendpoint=%q\n' "$bin" "$token_file" "$endpoint"
  cat <<'CHECK'
if [[ ${1:-} == self-check || ${1:-} == health ]]; then
  set -euo pipefail
  cd -- "$BEADS_DIR/.."
  info=$(printf 'Authorization: Bearer %s\n' "$(cat "$token_file")" |
    curl -qfsS --max-time 15 -H @- "https://$endpoint/identity?versions=1") || {
    echo "connected=false Check HTTPS to $endpoint and ask the owner to verify the machine credential." >&2
    exit 1
  }
  read -r actor project scopes <<< "$info"
  core=${scopes##* core=}
  scopes=${scopes% core=*}
  read -r _ _ version _ <<< "$("$bin/bd-hub" --version)"
  if [[ $core != 1.3.4 || $version != 1.4.0-rc.4 ]]; then
    echo "version=mismatch core=$core client=$version expected=1.3.4/1.4.0-rc.4 Deploy the pinned hub and reinstall." >&2
    exit 1
  fi
  metrics=$("$bin/bd-hub" metrics status)
  if [[ $metrics != 'Anonymous usage metrics: OFF'* ]]; then
    echo 'metrics=enabled Run bd-hub metrics off and retry.' >&2
    exit 1
  fi
  "$bin/bd-hub" ready --limit 1 >/dev/null || {
    echo 'connected=false Check ready.list and context scopes.' >&2
    exit 1
  }
  write=no
  if [[ " $scopes " == *" issues.update "* ]]; then write=ok; fi
  echo "connected=true identity=$actor project=$project read=ok write=$write delete=no sweep=no metrics=off core=$core client=$version"
  if [[ ${2:-} == --verbose ]]; then echo "scope=$scopes"; fi
  exit 0
fi
CHECK
  # The generated wrapper expands its own arguments at runtime.
  # shellcheck disable=SC2016
  printf 'case ${1:-} in\n  setup|agent-hook) exec node %q "$@" ;;\n' "$bin/beads-agent-setup.mjs"
  printf '  prime) cd -- %q || exit ;;\nesac\n' "$client"
  printf 'if ! command -v python3 >/dev/null; then echo "Install python3 for hub attribution." >&2; exit 1; fi\n'
  printf 'exec python3 %q %q "$@"\n' "$bin/beads-attribution.py" "$bin/bd-hub"
} > "$stage/bdh"
(
  cd "$client"
  unset BEADS_HTTP_TOKEN
  export BEADS_DIR="$client/.beads" BD_BACKUP_ENABLED=0
  export BEADS_HTTP_TOKEN_COMMAND="$endpoint=cat \"$token_file\""
  "$bin/bd-hub" connect "https://$endpoint" --expect-project-id "$project_id" >/dev/null
)
install -m 644 "$scripts/beads-agent-setup.js" "$bin/beads-agent-setup.mjs"
install -m 644 "$scripts/beads-attribution.py" "$bin/beads-attribution.py"
install -m 644 "$scripts/beads-read.py" "$bin/beads-read.py"
install -m 755 "$stage/bdh" "$bin/bdh"
install -m 755 "$scripts/beads-task-hook" "$scripts/beads-close-merged" "$bin/"
"$bin/bdh" self-check
printf 'Installed %s/bdh as %s\n' "$bin" "$name"
