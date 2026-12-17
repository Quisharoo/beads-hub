#!/usr/bin/env bash
# Kept for existing instructions; install-launchd.sh owns plist rendering.
exec "$(dirname "${BASH_SOURCE[0]}")/install-launchd.sh" ops-dispatch "$@"
