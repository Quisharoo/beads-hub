#!/usr/bin/env bash
# The Dolt root credential has one owner: the file this script writes. Beads
# reads Dolt passwords from its default credentials path, which this script
# links to that file, so every bd the hub runs (core, household, spaces,
# reclaim, deploy) presents it with no per-unit setting. Dolt's own CLI gets it
# through this script. Backups use Dolt's local superuser and need no password.
#
# Usage: dolt-root.sh ensure                 create the credential once and set it on root
#        dolt-root.sh sql                    run SQL from stdin as root
#        dolt-root.sh with-password CMD...   run CMD with BEADS_DOLT_PASSWORD set, for
#                                            bd init, which reads no credentials file
set -euo pipefail
umask 077
config="$HOME/.config/beads-hub"
file="$config/dolt-credentials"
link="$HOME/.config/beads/credentials"
dolt="$HOME/services/beads-hub/bin/dolt"
port=18130
if [[ ${1:-} == --local ]]; then
  dolt=$2
  port=$3
  shift 3
fi
endpoint=127.0.0.1:$port
export DOLT_ROOT_PATH="$HOME/.local/state/beads-hub/dolt-config"

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

password() {
  [[ -f $file && ! -L $file && -O $file && $(stat -c %a "$file" 2>/dev/null || stat -f %Lp "$file") == 600 ]] ||
    fail "$file must be an operator-owned, mode 0600 regular file. Fix its mode, or remove it and rerun deploy.sh to generate a new one."
  local value
  value=$(sed -n 's/^password = \([0-9a-f]\{48\}\)$/\1/p' "$file")
  [[ $value =~ ^[0-9a-f]{48}$ ]] ||
    fail "$file must hold one [$endpoint] section with a 48-hex-digit 'password = ...' line."
  printf '%s' "$value"
}

# The password travels in the environment, the SQL on stdin: neither in argv.
root_sql() {
  DOLT_CLI_PASSWORD=$1 "$dolt" --host 127.0.0.1 --port "$port" --no-tls -u root sql
}

accepts() {
  printf 'SELECT 1;\n' | root_sql "$1" >/dev/null 2>&1
}

link_credentials() {
  if [[ -L $link && $(readlink "$link") == "$file" ]]; then return; fi
  [[ ! -e $link && ! -L $link ]] ||
    fail "$link exists and is not the hub's link to $file. Beads reads Dolt passwords from it: move its sections into $file, remove it, then rerun deploy.sh."
  install -d -m 700 "${link%/*}"
  ln -s "$file" "$link"
}

ensure() {
  if [[ ! -e $file && ! -L $file ]]; then
    install -d -m 700 "$config"
    local stage
    stage=$(mktemp "$config/.dolt-credentials.XXXXXXXX")
    printf '# Dolt root on the hub loopback listener, written by hub/dolt-root.sh.\n[%s]\npassword = %s\n' \
      "$endpoint" "$(openssl rand -hex 24)" > "$stage"
    mv -- "$stage" "$file"
  fi
  local saved session
  saved=$(password)
  link_credentials
  if accepts "$saved"; then
    session=$saved
  elif accepts ''; then
    session=
  else
    fail "Dolt at $endpoint refused root with the password in $file and with an empty one. If root's password was changed by hand, put it in $file and rerun deploy.sh."
  fi
  if accepts ''; then
    local host
    for host in localhost 127.0.0.1 ::1 %; do
      printf "ALTER USER IF EXISTS 'root'@'%s' IDENTIFIED BY '%s';\n" "$host" "$saved"
    done | root_sql "$session" >/dev/null
  fi
  accepts "$saved" || fail "Dolt at $endpoint did not accept the root password from $file after setting it."
  ! accepts '' ||
    fail "Dolt root still accepts an empty password (one owner for core credentials: $file). Find the root account with an empty password in mysql.user and set it from $file."
}

case ${1:-} in
  ensure) ensure ;;
  sql) root_sql "$(password)" ;;
  with-password)
    shift
    (($#)) || fail 'Usage: dolt-root.sh with-password CMD...'
    BEADS_DOLT_PASSWORD=$(password)
    export BEADS_DOLT_PASSWORD
    exec "$@"
    ;;
  *) echo 'Usage: dolt-root.sh (ensure|sql|with-password CMD...)' >&2; exit 2 ;;
esac
