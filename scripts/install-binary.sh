# A machine credential only goes to the hub that issued it.
pin_hub() {
  local pin="$config/issuer"
  if compgen -G "$config/*.gateway.token" >/dev/null || [[ -f $config/enrolling.token ]]; then
    if [[ -f $pin ]]; then
      [[ $(cat "$pin") == "$host" ]] && return
    elif grep -Eqs "https://${host//./\\.}([:/\"]|\$)" "$client/.beads/http_target.json"; then
      printf '%s\n' "$host" > "$pin"
      return
    fi
    echo "Nothing was sent to $host: the saved Beads credential is for a different or unknown hub. Ask the owner. For the same hub, write its DNS name to $pin. To change hubs, remove $config/*.token first." >&2
    exit 1
  fi
  printf '%s\n' "$host" > "$pin"
}
version=$(cd "$client" && "$bin/bd-hub" --version 2>/dev/null) || version=
if [[ ! $version =~ ^bd\ version\ 1\.4\.0-rc\.4([[:space:]]|$) ]]; then
  # SHA-256 digests from the official v1.4.0-rc.4 release assets.
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) platform=darwin_arm64; sha=1948043516832458f8cb06203acde618a7966c0f61176b2d4352e5b3dd5c3365 ;;
    Linux-x86_64) platform=linux_amd64; sha=d4b7634583c533d88f23a56b155bda53b9fe0d975973cd278c1d7ea9863478e6 ;;
    Darwin-x86_64) platform=darwin_amd64; sha=0334fe07603d0a0093f51b5f24e1c8d6519e4339190ea50d08e365a470b11072 ;;
    Linux-aarch64|Linux-arm64) platform=linux_arm64; sha=78785a5b7a34f3f34631c2cd6b5b03296a0dbbe231864a51f58591ae45a5389f ;;
    *) echo "Supported platforms are macOS and Linux on arm64 or amd64" >&2; exit 1 ;;
  esac
  if command -v sha256sum >/dev/null; then check=(sha256sum); else check=(shasum -a 256); fi
  archive="beads_1.4.0-rc.4_${platform}.tar.gz"
  curl -qfsSL --retry 2 --max-time 180 "https://github.com/gastownhall/beads/releases/download/v1.4.0-rc.4/$archive" -o "$stage/$archive" || { echo "Allow github.com and release-assets.githubusercontent.com on HTTPS and retry." >&2; exit 1; }
  (cd "$stage" && printf '%s  %s\n' "$sha" "$archive" | "${check[@]}" -c - && tar --no-same-owner -xzf "$archive" bd)
  install -m 755 "$stage/bd" "$bin/bd-hub"
fi
(cd "$client" && "$bin/bd-hub" metrics off >/dev/null)
# curl and Go prefer different cases. Scope the override to hub traffic.
use_hub_proxy() {
  if [[ -n ${BEADS_HUB_PROXY:-} ]]; then
    export HTTPS_PROXY="$BEADS_HUB_PROXY" https_proxy="$BEADS_HUB_PROXY"
    unset NO_PROXY no_proxy
  fi
}
