if command -v git >/dev/null; then git -C "$client" init -q --template=; fi
{
  printf '#!/usr/bin/env bash\nunset BEADS_HTTP_TOKEN\nexport BD_BACKUP_ENABLED=0\n'
  printf 'export BEADS_DIR=%q\nexport BEADS_ACTOR=%q\nexport BEADS_HTTP_TOKEN_COMMAND=%q\n' \
    "$client/.beads" "$name" "$endpoint=cat \"$token_file\""
  printf 'bin=%q\\ntoken_file=%q\\nendpoint=%q\\n' "$bin" "$token_file" "$endpoint"
  cat <<'CHECK'
if [[ ${1:-} == self-check ]]; then
  set -euo pipefail
  cd -- "$BEADS_DIR/.."
  info=$(printf 'Authorization: Bearer %s\\n' "$(cat "$token_file")" |
    curl -qfsS --max-time 15 -H @- "https://$endpoint/identity") || {
    echo 'connected=false Check gateway access and owner approval.' >&2
    exit 1
  }
  "$bin/bd-hub" ready --limit 1 >/dev/null || {
    echo 'connected=false Check ready.list and context scopes.' >&2
    exit 1
  }
  read -r actor project scopes <<< "$info"
  write=false
  if [[ " $scopes " == *" issues.update "* ]]; then write=true; fi
  echo "connected=true identity=$actor project=$project write=$write scope=$scopes"
  exec "$bin/bd-hub" --version
fi
CHECK
  # The generated wrapper expands its own arguments at runtime.
  # shellcheck disable=SC2016
  printf 'case ${1:-} in\n  setup|agent-hook) exec node %q "$@" ;;\n' "$bin/beads-agent-setup.mjs"
  printf '  create|new|update|ready) if command -v python3 >/dev/null; then exec python3 %q %q "$@"; fi ;;\n' "$bin/beads-attribution.py" "$bin/bd-hub"
  printf '  prime) cd -- %q || exit ;;\nesac\n' "$client"
  printf 'exec %q "$@"\n' "$bin/bd-hub"
} > "$stage/bdh"
(cd "$client" && bash "$stage/bdh" connect "https://$endpoint" --expect-project-id "$project_id")
install -m 644 "$scripts/beads-agent-setup.js" "$bin/beads-agent-setup.mjs"
install -m 644 "$scripts/beads-attribution.py" "$bin/beads-attribution.py"
install -m 755 "$stage/bdh" "$bin/bdh"
install -m 755 "$scripts/beads-task-hook" "$scripts/beads-close-merged" "$bin/"
"$bin/bdh" self-check
printf 'Installed %s/bdh as %s\n' "$bin" "$name"
