#!/usr/bin/env bash
# Issue a local key once. Only its digest goes to the enrollment service.
set +x
set -euo pipefail
umask 077
host=${BEADS_HUB_HOST:?Set BEADS_HUB_HOST to the hub DNS name}
[[ $host =~ ^[a-z0-9][a-z0-9.-]+$ ]]
kind=${1:-}
file=${2:-}
if [[ ! $kind =~ ^(cloud|person|agent|app)$ || -z $file ]]; then
  echo "Usage: $0 cloud|person|agent|app private-key-file" >&2
  exit 2
fi
# Private CA (decision 0007): trust the owner's CA for this request only,
# after checking it against the pin the owner gave out of band.
trust=()
if [[ -n ${BEADS_HUB_CA:-} ]]; then
  [[ ${BEADS_HUB_CA_SHA256:-} =~ ^[a-f0-9]{64}$ ]] || { echo 'Set BEADS_HUB_CA_SHA256 to the CA checksum the owner gave you with BEADS_HUB_CA.' >&2; exit 2; }
  ca=$(mktemp)
  trap 'rm -f -- "$ca"' EXIT
  cat -- "$BEADS_HUB_CA" > "$ca" || { echo "Cannot read BEADS_HUB_CA. Give the path to the owner's CA file." >&2; exit 2; }
  if [[ $(openssl dgst -sha256 -r < "$ca" | cut -d' ' -f1) != "$BEADS_HUB_CA_SHA256" ]]; then
    echo "Nothing was sent to $host: BEADS_HUB_CA does not match BEADS_HUB_CA_SHA256. Get both from the owner again." >&2
    exit 1
  fi
  trust=(--cacert "$ca")
fi
if [[ ! -e $file ]]; then
  (set -C; openssl rand -hex 32 > "$file")
fi
[[ $(cat -- "$file") =~ ^[a-f0-9]{64}$ ]]
digest=$(tr -d '\n' < "$file" | openssl dgst -sha256 -r | cut -d' ' -f1)
link=$(printf %s "$digest" | curl -fsS ${trust[@]+"${trust[@]}"} --max-time 15 -H "X-Beads-Kind: $kind" --data-binary @- "https://$host/enroll")
[[ $link == "https://$host:10000/approve/"* ]]
printf 'Ask the owner to match %s at %s\n' "${digest:0:12}" "$link"
