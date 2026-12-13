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
if [[ ! -e $file ]]; then
  (set -C; openssl rand -hex 32 > "$file")
fi
[[ $(cat -- "$file") =~ ^[a-f0-9]{64}$ ]]
digest=$(tr -d '\n' < "$file" | openssl dgst -sha256 -r | cut -d' ' -f1)
link=$(printf %s "$digest" | curl -fsS --max-time 15 -H "X-Beads-Kind: $kind" --data-binary @- "https://$host/enroll")
[[ $link == "https://$host:10000/approve/"* ]]
printf 'Ask the owner to match %s at %s\n' "${digest:0:12}" "$link"
