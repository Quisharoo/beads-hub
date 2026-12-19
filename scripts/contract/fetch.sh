#!/usr/bin/env bash
# Fetch the hub's binaries on Linux amd64 or arm64, from the same pins the
# hub ships: the core that hub/prepare-core.sh builds, the client digest in
# scripts/install-binary.sh and the Dolt version hub/deploy.sh requires.
# Usage: fetch.sh <out dir> [--prebuilt|--auto]  -> <out>/core/bd, <out>/bd, <out>/dolt
#   --prebuilt  require this arch's reviewed core pin (no Go)
#   --auto      use the pin when there is one, else build the core from source
set -euo pipefail
out=$1
repo=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$out"
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
case $(uname -m) in
  x86_64 | amd64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "Hub binaries exist for Linux amd64 and arm64, not $(uname -m)" >&2; exit 1 ;;
esac
pin="$repo/hub/core-linux-$arch.pin"

if [[ ${2:-} == --prebuilt ]]; then
  # Clean install: require the shipped core, without a Go toolchain.
  test -f "$pin"
  bash "$repo/hub/prepare-core.sh" "$out" "$stage"
elif [[ ${2:-} == --auto ]]; then
  # Image build: the shipped core when this arch has a pin, else a source build.
  bash "$repo/hub/prepare-core.sh" "$out" "$stage"
else
  if [[ ! -x $out/core/bd ]]; then
    rm -rf -- "$out/core"
    DIBS_CORE_MODE=source bash "$repo/hub/prepare-core.sh" "$out" "$stage"
  fi

  # Exercise the shipped asset on every contract run, even on a source cache hit.
  if [[ -f $pin && ${DIBS_CORE_MODE:-auto} != source ]]; then
    # Only the install prerequisites are visible, even on a runner with Go.
    mkdir "$stage/installed" "$stage/tools"
    for tool in bash dirname uname sha256sum curl chmod mkdir install; do
      ln -s "$(command -v "$tool")" "$stage/tools/$tool"
    done
    PATH="$stage/tools" bash "$repo/hub/prepare-core.sh" "$stage/installed" "$stage"
    cmp "$out/core/bd" "$stage/installed/core/bd"
  fi
fi

line=$(grep -F "platform=linux_$arch;" "$repo/scripts/install-binary.sh")
sha=$(sed -E 's/.*sha=([0-9a-f]{64}).*/\1/' <<< "$line")
version=$(grep -oE 'releases/download/v[0-9.]+' "$repo/scripts/install-binary.sh" | head -1 | sed 's|.*/v||')
archive=beads_${version}_linux_${arch}.tar.gz
curl -fsSL --retry 3 --max-time 180 -o "$stage/$archive" \
  "https://github.com/gastownhall/beads/releases/download/v$version/$archive"
(cd "$stage" && printf '%s  %s\n' "$sha" "$archive" | sha256sum -c - >/dev/null && tar -xzf "$archive" bd)
install -m 755 "$stage/bd" "$out/bd"

dolt_version=$(grep -oE "dolt version [0-9.]+" "$repo/hub/deploy.sh" | head -1 | cut -d' ' -f3)
# SHA-256 of dolt-linux-<arch>.tar.gz, equal to the per-asset digests on the
# dolthub/dolt v$dolt_version release.
case $arch in
  amd64) dolt_sha=ab4f57f6031da5123d4edb9fa43676d5fe50cd08d099cdf3e0ae632bf378dbba ;;
  arm64) dolt_sha=56d1fbf89f173ba386421f13d401efce1dc1bd50f7f981ce37479b6aaa548d69 ;;
esac
[[ $dolt_version == 2.7.5 ]] || { echo "deploy.sh requires Dolt $dolt_version; update the digest in $0" >&2; exit 1; }
curl -fsSL --retry 3 --max-time 180 -o "$stage/dolt.tar.gz" \
  "https://github.com/dolthub/dolt/releases/download/v$dolt_version/dolt-linux-$arch.tar.gz"
(cd "$stage" && printf '%s  %s\n' "$dolt_sha" dolt.tar.gz | sha256sum -c - >/dev/null && tar -xzf dolt.tar.gz)
install -m 755 "$stage/dolt-linux-$arch/bin/dolt" "$out/dolt"
"$out/core/bd" --version; "$out/bd" --version; v=$("$out/dolt" version); echo "${v%%$'\n'*}"
