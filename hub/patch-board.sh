#!/usr/bin/env bash
set -euo pipefail

board=$1
patch_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/board" && pwd)
upstream="$board/node_modules/beads-ui"
test -s "$upstream/LICENSE"
node "$patch_dir/restore-sources.js" "$upstream/app"
git -C "$upstream" apply --whitespace=error "$patch_dir/unsupported-http.patch"
"$board/node_modules/.bin/esbuild" "$upstream/app/main.js" \
  --bundle --format=esm --platform=browser --target=es2020 --sourcemap --minify \
  --legal-comments=none --outfile="$upstream/app/main.bundle.js"
