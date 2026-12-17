#!/usr/bin/env bash
set -euo pipefail

release=$1
stage=$2
here=$(cd "$(dirname "$0")" && pwd)
# v1.4.0, pinned to the same commit as the stock binary used for maintenance.
commit=98652e20e06d6e1f5d20c54533dd5640119f6bc2
archive="$stage/beads-source.tar.gz"
source="$stage/beads-$commit"
curl -fsSL --retry 3 --max-time 180 \
  "https://codeload.github.com/gastownhall/beads/tar.gz/$commit" -o "$archive"
printf '%s  %s\n' 071eb3e07796c5b84f47337a5bc8201f045bc5d136c3f6ea041e5ddc91deb319 "$archive" |
  sha256sum -c -
tar -xzf "$archive" -C "$stage"
mkdir "$release/core"
(
  cd "$source"
  git apply --unidiff-zero "$here/core-memory-author.patch"
  # This binary only serves the external Dolt workspace. The installed stock
  # binary still handles workspace initialization and administrative commands.
  GOMAXPROCS=2 GOTOOLCHAIN=go1.27.3 CGO_ENABLED=0 go build -p 2 -mod=readonly -trimpath -tags=gms_pure_go \
    -ldflags '-s -w -X main.Version=1.4.0 -X main.Build=hub' \
    -o "$release/core/bd" ./cmd/bd
)
[[ $("$release/core/bd" --version) == 'bd version 1.4.0 (hub)' ]]
