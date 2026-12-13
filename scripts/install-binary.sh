version=$(cd "$client" && "$bin/bd-hub" --version 2>/dev/null) || version=
if [[ ! $version =~ ^bd\ version\ 1\.4\.0-rc\.4([[:space:]]|$) ]]; then
  # SHA-256 digests from the official v1.4.0-rc.4 release assets.
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) platform=darwin_arm64; check=(shasum -a 256); sha=1948043516832458f8cb06203acde618a7966c0f61176b2d4352e5b3dd5c3365 ;;
    Linux-x86_64) platform=linux_amd64; check=(sha256sum); sha=d4b7634583c533d88f23a56b155bda53b9fe0d975973cd278c1d7ea9863478e6 ;;
    Darwin-x86_64) platform=darwin_amd64; check=(shasum -a 256); sha=0334fe07603d0a0093f51b5f24e1c8d6519e4339190ea50d08e365a470b11072 ;;
    Linux-aarch64|Linux-arm64) platform=linux_arm64; check=(sha256sum); sha=78785a5b7a34f3f34631c2cd6b5b03296a0dbbe231864a51f58591ae45a5389f ;;
    *) echo "Supported platforms are macOS and Linux on arm64 or amd64" >&2; exit 1 ;;
  esac
  archive="beads_1.4.0-rc.4_${platform}.tar.gz"
  curl -qfsSL --retry 2 --max-time 180 "https://github.com/gastownhall/beads/releases/download/v1.4.0-rc.4/$archive" -o "$stage/$archive"
  (cd "$stage" && printf '%s  %s\n' "$sha" "$archive" | "${check[@]}" -c - && tar -xzf "$archive" bd)
  install -m 755 "$stage/bd" "$bin/bd-hub"
fi
