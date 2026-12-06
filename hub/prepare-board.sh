#!/usr/bin/env bash
set -euo pipefail

release=$1 stage=$2
board="$stage/board"
mkdir -p "$board/bin"
cp "$release"/hub/board/package{,-lock}.json "$board/"
archive=beads_1.4.0-rc.4_linux_amd64.tar.gz
curl -fsSL --retry 3 --max-time 180 \
  "https://github.com/gastownhall/beads/releases/download/v1.4.0-rc.4/$archive" \
  -o "$board/$archive"
(
  cd "$board"
  npm ci --include=dev --ignore-scripts --no-audit --no-fund
  bash "$release/hub/patch-board.sh" "$board"
  printf '%s  %s\n' d4b7634583c533d88f23a56b155bda53b9fe0d975973cd278c1d7ea9863478e6 "$archive" |
    sha256sum --check
  tar -xzf "$archive" -C bin bd
  rm -- "$archive"
)
[[ $("$board/bin/bd" --version) =~ ^bd\ version\ 1\.4\.0-rc\.4([[:space:]]|$) ]]
mv -T "$board" "$release/board"
