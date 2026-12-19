#!/usr/bin/env bash
# Fetch the contract test's binaries on Linux x86_64, from the same pins the
# hub ships: the core that hub/prepare-core.sh builds, the client digest in
# scripts/install-binary.sh and the Dolt version hub/deploy.sh requires.
# Usage: fetch.sh <out dir> [--prebuilt]  -> <out>/core/bd, <out>/bd, <out>/dolt
set -euo pipefail
out=$1
repo=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$out"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT

if [[ ${2:-} == --prebuilt ]]; then
  # Clean image build: require the shipped core, without a Go toolchain.
  test -f "$repo/hub/core-linux-amd64.pin"
  bash "$repo/hub/prepare-core.sh" "$out" "$stage"
else
  if [[ ! -x $out/core/bd ]]; then
    rm -rf -- "$out/core"
    DIBS_CORE_MODE=source bash "$repo/hub/prepare-core.sh" "$out" "$stage"
  fi

  # Exercise the shipped asset on every contract run, even on a source cache hit.
  if [[ -f $repo/hub/core-linux-amd64.pin && ${DIBS_CORE_MODE:-auto} != source ]]; then
    # Only the install prerequisites are visible, even on a runner with Go.
    mkdir "$stage/installed" "$stage/tools"
    for tool in bash dirname uname sha256sum curl chmod mkdir install; do
      ln -s "$(command -v "$tool")" "$stage/tools/$tool"
    done
    PATH="$stage/tools" bash "$repo/hub/prepare-core.sh" "$stage/installed" "$stage"
    cmp "$out/core/bd" "$stage/installed/core/bd"
  fi
fi

line=$(grep -E '^ *Linux-x86_64\)' "$repo/scripts/install-binary.sh")
sha=$(sed -E 's/.*sha=([0-9a-f]{64}).*/\1/' <<< "$line")
version=$(grep -oE 'releases/download/v[0-9.]+' "$repo/scripts/install-binary.sh" | head -1 | sed 's|.*/v||')
archive=beads_${version}_linux_amd64.tar.gz
curl -fsSL --retry 3 --max-time 180 -o "$stage/$archive" \
  "https://github.com/gastownhall/beads/releases/download/v$version/$archive"
(cd "$stage" && printf '%s  %s\n' "$sha" "$archive" | sha256sum -c - >/dev/null && tar -xzf "$archive" bd)
install -m 755 "$stage/bd" "$out/bd"

dolt_version=$(grep -oE "dolt version [0-9.]+" "$repo/hub/deploy.sh" | head -1 | cut -d' ' -f3)
# SHA-256 of dolt-linux-amd64.tar.gz from the dolthub/dolt v$dolt_version release.
dolt_sha=ab4f57f6031da5123d4edb9fa43676d5fe50cd08d099cdf3e0ae632bf378dbba
[[ $dolt_version == 2.7.5 ]] || { echo "deploy.sh requires Dolt $dolt_version; update the digest in $0" >&2; exit 1; }
curl -fsSL --retry 3 --max-time 180 -o "$stage/dolt.tar.gz" \
  "https://github.com/dolthub/dolt/releases/download/v$dolt_version/dolt-linux-amd64.tar.gz"
(cd "$stage" && printf '%s  %s\n' "$dolt_sha" dolt.tar.gz | sha256sum -c - >/dev/null && tar -xzf dolt.tar.gz)
install -m 755 "$stage/dolt-linux-amd64/bin/dolt" "$out/dolt"
"$out/core/bd" --version; "$out/bd" --version; v=$("$out/dolt" version); echo "${v%%$'\n'*}"
