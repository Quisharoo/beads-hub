#!/usr/bin/env bash
# Render the ops-dispatch launchd plist for this checkout. Writes the plist only;
# it never loads, unloads or replaces a running job. Prints the launchctl steps.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
checkout="$(cd "$here/.." && pwd)"
out="${1:-$HOME/Library/LaunchAgents/com.quisharoo.ops-dispatch.plist}"
mkdir -p "$(dirname "$out")" "$HOME/Library/Logs/ops-dispatch"
sed -e "s|__CHECKOUT__|$checkout|g" -e "s|__HOME__|$HOME|g" \
  "$here/com.quisharoo.ops-dispatch.plist.template" > "$out"
plutil -lint "$out" >/dev/null
echo "wrote $out (dispatch.py from origin/main via $checkout)"
echo "load:   launchctl bootout gui/\$(id -u)/com.quisharoo.ops-dispatch 2>/dev/null; launchctl bootstrap gui/\$(id -u) $out"
echo "unload: launchctl bootout gui/\$(id -u)/com.quisharoo.ops-dispatch"
