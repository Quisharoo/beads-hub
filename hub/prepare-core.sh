#!/usr/bin/env bash
set -euo pipefail

release=$1
stage=$2
# v1.3.4, pinned to the same commit as the stock binary used for maintenance.
commit=7ef2fd05eb0cd3bdbde051f93cfc14ccf270cdde
archive="$stage/beads-source.tar.gz"
source="$stage/beads-$commit"
curl -fsSL --retry 3 --max-time 180 \
  "https://codeload.github.com/gastownhall/beads/tar.gz/$commit" -o "$archive"
printf '%s  %s\n' fcf0e7a23c889b24a6c4cc0edb5053a602d3a410dc1fb0c6efaa5574c3118682 "$archive" |
  sha256sum --check
tar -xzf "$archive" -C "$stage"
mkdir "$release/core"
(
  cd "$source"
  patch -p1 --batch --fuzz=0 < "$release/hub/core-heartbeat.patch"
  # This binary only serves the external Dolt workspace. The installed stock
  # binary still handles workspace initialization and administrative commands.
  GOMAXPROCS=2 GOTOOLCHAIN=go1.26.10 CGO_ENABLED=0 go build -p 2 -mod=readonly -trimpath -tags=gms_pure_go \
    -ldflags '-s -w -X main.Version=1.3.4 -X main.Build=hub-heartbeat' \
    -o "$release/core/bd" ./cmd/bd
)
[[ $("$release/core/bd" --version) == 'bd version 1.3.4 (hub-heartbeat)' ]]
