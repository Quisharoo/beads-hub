#!/usr/bin/env bash
# Render ops/com.quisharoo.<job>.plist.template for this checkout. Writes the
# plist only; it never loads, unloads or replaces a running job. Prints the
# launchctl steps. Usage: install-launchd.sh <job> [plist path]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
checkout="$(cd "$here/.." && pwd)"
job=${1:?Usage: install-launchd.sh <job> [plist path]}
template="$here/com.quisharoo.$job.plist.template"
[[ -f $template ]] || { echo "No $template. Jobs: $(cd "$here" && ls com.quisharoo.*.plist.template | sed 's/com.quisharoo.//;s/.plist.template//' | tr '\n' ' ')" >&2; exit 2; }
label="com.quisharoo.$job"
out="${2:-$HOME/Library/LaunchAgents/$label.plist}"
mkdir -p "$(dirname "$out")" "$HOME/Library/Logs/$job"
sed -e "s|__CHECKOUT__|$checkout|g" -e "s|__HOME__|$HOME|g" "$template" > "$out"
plutil -lint "$out" >/dev/null
echo "wrote $out (runs from origin/main via $checkout)"
echo "load:   launchctl bootout gui/\$(id -u)/$label 2>/dev/null; launchctl bootstrap gui/\$(id -u) $out"
echo "unload: launchctl bootout gui/\$(id -u)/$label"
