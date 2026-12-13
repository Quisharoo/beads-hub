# Beads hub

Beads tracks shared agent tasks. The hub keeps its database outside the
checkout.

| Loopback listener | Service            | Ingress                |
| ----------------- | ------------------ | ---------------------- |
| 18130             | Dolt SQL           | Tailnet TCP on 13306   |
| 18131             | Beads v1.3.4 HTTP  | None                   |
| 18132             | MCP and OAuth      | Funnel HTTPS on 443    |
| 18133             | CLI and automation | Tailnet HTTPS on 10443 |
| 18136             | Household HTTP     | None                   |
| serve.sock        | Private gateway    | Tailnet HTTPS on 10000 |

Keep core credentials on the hub. Only the gateway and an optional local
break-glass operator need one. Both HTTPS ports terminate at the gateway. The
CLI and automation APIs have separate token registries and scopes. The Dolt
route is for the read-only `beads_ro` user; root stays loopback-only.

## Release constraints

Set `BEADS_RELEASE_ORIGIN` to the exact trusted Git remote URL. Releases
validate `main` and the requested commit against that remote. Hosts sharing
resources with other jobs can configure `BEADS_SYNC_WINDOWS_UTC`
(space-separated `HHMM-HHMM` UTC ranges), `BEADS_SYNC_LOCK` (an absolute
lock-file path) and `BEADS_SYNC_UNIT` (a systemd user unit). Deploy and rollback
check these constraints before preparation and again before activation. A
missing lock file is skipped. Existing locks are probed read-only with
`flock -n -E 75`. Beads manages its own units, slice and release paths.

| Beads unit | MemoryMax | CPUQuota |
| ---------- | --------: | -------: |
| Dolt       |      768M |      50% |
| Core       |      256M |      25% |
| Public     |      192M |      25% |
| Automation |      128M |      25% |
| Household  |      128M |      25% |
| Backup     |      256M |      25% |

All units run in `beads-hub.slice` with a shared `MemoryMax=1152M`. The private
resident unit ceilings add up to 1152 MiB. The optional household core and
backups share that budget with the resident services.

## Local checks

Run `npm run setup && npm run all` from the checkout. Releases install gateway
dependencies from `hub/package-lock.json`.

## Private first release

1. Install verified Linux amd64
   [Beads v1.3.4](https://github.com/gastownhall/beads/releases/tag/v1.3.4) and
   [Dolt v2.7.5](https://github.com/dolthub/dolt/releases/tag/v2.7.5) binaries
   at `~/services/beads-hub/bin/bd` and `~/services/beads-hub/bin/dolt`. Verify
   the upstream checksums. Confirm Node.js 22.16+ (24 LTS recommended), npm, jq,
   curl, flock, patch, Go 1.26.5+ with toolchain downloads enabled and the
   systemd user manager are available. Release preparation installs the locked
   hub dependencies, runs the gateway tests, and builds the HTTP core from the
   checksum-pinned Beads v1.3.4 source (`hub/prepare-core.sh`). The build adds
   the HTTP heartbeat operation over the existing lease transaction
   (`hub/core-heartbeat.patch`). The core units run `current/core/bd` and use
   the same workspace, host allowlist and gateway token registry; the stock
   `bin/bd` handles workspace initialization and administrative commands. Before
   checking the pinned Dolt version, it disables update notices in the hub’s
   isolated Dolt config under `~/.local/state/beads-hub/dolt-config`.
2. Create `~/.config/beads-hub` mode 0700 on the hub host. Copy the structure of
   [deploy.env.example](../hub/deploy.env.example) to an operator-owned, mode
   0600 `~/.config/beads-hub/deploy.env`. Use literal assignments without quotes
   and set `BEADS_EXPECTED_HOST` and `BEADS_RELEASE_ORIGIN` before the first
   private release. Set the other public MCP values only when enabling public
   MCP.

   | Setting                 | Value                                                                                                 |
   | ----------------------- | ----------------------------------------------------------------------------------------------------- |
   | `BEADS_EXPECTED_HOST`   | The node’s Tailscale DNS name without the trailing dot. Verify it against `tailscale status --json`.  |
   | `BEADS_PUBLIC_URL`      | The intended HTTPS origin, with no port, path or trailing slash. For Funnel, use the node’s DNS name. |
   | `BEADS_GITHUB_OWNER_ID` | The positive numeric GitHub account ID that can authorize public MCP.                                 |

   Every release checks this file and matches the expected DNS name against the
   running Tailscale node. The core service uses it for its allowed host and the
   public service reads the URL and owner ID from it.

   Provision the following files directly from your secret store on the hub
   host, with shell tracing off and file mode 0600.

   | Credential                      | Destination                                                                                   |
   | ------------------------------- | --------------------------------------------------------------------------------------------- |
   | `BEADS_HUB_GATEWAY_TOKEN`       | `gateway-token` and one line in `core-tokens`                                                 |
   | `BEADS_HUB_AUTOMATION_<CLIENT>` | Deliver to that client, store only the SHA-256 digest and its tool scope in `automation.json` |

   Use [automation.json.example](../hub/automation.json.example). Generate each
   token from at least 32 random bytes, hex encoded. Use an empty JSON object
   for automation until a client exists.

3. SSH to the hub host, then deploy manually from the beads-hub checkout on
   `main` with the canonical GitHub remote. The host keeps that checkout at its
   clone path. The script fetches `origin/main` again before accepting the
   requested full SHA. The default starts Dolt, core, automation, a backup and
   the nightly timer, and the reclaim timer. The public unit is installed,
   stopped and disabled.

   ```bash
   cd ~/code/beads-hub
   git switch main
   git fetch origin main
   release_sha=$(git rev-parse origin/main)
   git show "$release_sha:hub/deploy.sh" | bash -s -- deploy "$release_sha"
   journalctl --user -u beads-hub-backup.service -n 15
   jq -r .project_id ~/.local/state/beads-hub/workspace/.beads/metadata.json
   ```

4. After loopback checks pass, compare `tailscale serve status` with the port
   table and add the private routes. On the hub host, the route changes required
   `sudo -n` because the unprivileged user lacked permission.

   ```bash
   sudo -n tailscale serve --bg --https=10000 "unix:$HOME/.config/beads-hub/serve.sock"
   sudo -n tailscale serve --bg --https=10443 http://127.0.0.1:18133
   tailscale serve status
   ```

   Verify off-tailnet that 10000 and 10443 are unreachable. From the tailnet,
   connect with the project pin, make a disposable issue and check its history.
   Check that the read-only automation token gets 403 for a write.

5. For explicit code rollback run
   `bash ~/services/beads-hub/current/hub/deploy.sh rollback <prior-full-sha>`
   from the same `main` checkout. The target must already be prepared and be an
   ancestor of this repo’s `origin/main`. Database and OAuth state stay outside
   release rollback. Public OAuth stores its local client, consent, and token
   state in `~/.local/state/beads-hub/oauth/oauth.sqlite`. The same explicit
   public flag is required to keep MCP enabled on rollback. An activation
   failure restores the prior public unit state and the prior release’s reclaim
   timer. Rolling back to a release before the timer removes its units.

The reclaim timer checks every two minutes. It runs
`bd reclaim --older-than 10m` against the hub workspace. Claims have a
five-minute lease, then a ten-minute grace period before they are eligible to
return to open. The service loads `deploy.env`, so the timer honors the same
optional `BEADS_SYNC_WINDOWS_UTC`, `BEADS_SYNC_LOCK` and `BEADS_SYNC_UNIT`
constraints as releases: it skips configured windows and runs only when it can
take a shared lock on the release lock and any configured lock file. Check it
with `systemctl --user list-timers beads-hub-reclaim.timer` and
`journalctl --user -u beads-hub-reclaim.service`.

## Optional standalone GitHub OAuth listener

For the installer listener with owner approval, use
[ChatGPT and Claude](#chatgpt-and-claude) instead. Keep this standalone listener
disabled when using approval codes.

Set `BEADS_PUBLIC_URL` and `BEADS_GITHUB_OWNER_ID` in `deploy.env` before a
release with `--enable-public`.

With the owner's approval, create the GitHub OAuth App in **Settings → Developer
settings → OAuth Apps → New OAuth App**. Use **Application name** `Beads Hub`,
**Homepage URL** the value of `BEADS_PUBLIC_URL`, and **Authorization callback
URL** that same origin with `/auth/callback/github` appended. The optional
description is `Shared agent task queue`. Leave device flow off. Use the GitHub
account that matches `BEADS_GITHUB_OWNER_ID` in `deploy.env`.

| Credential                       | Mode 0600 destination under `~/.config/beads-hub`         |
| -------------------------------- | --------------------------------------------------------- |
| `BEADS_HUB_GITHUB_CLIENT_ID`     | `hub.env` as `BEADS_GITHUB_CLIENT_ID`                     |
| `BEADS_HUB_GITHUB_CLIENT_SECRET` | `github-client-secret`                                    |
| `BEADS_HUB_OAUTH_SIGNING_KEY`    | `oauth-signing-key`, at least 32 random bytes hex encoded |

The public gateway uses Better Auth for OAuth and the MCP SDK for Streamable
HTTP. Use [hub.env.example](../hub/hub.env.example) with the connectors' exact
redirect URLs. Activate the same merged SHA with the opt-in flag. This starts
and probes the public listener on loopback.

```bash
git show "$release_sha:hub/deploy.sh" | bash -s -- deploy "$release_sha" --enable-public
```

After the OAuth readiness check passes, enable Funnel as a separate operator
action. Ensure the tailnet policy grants Funnel capability and HTTPS certificate
provisioning.

```bash
tailscale funnel --bg --https=443 http://127.0.0.1:18132
tailscale funnel status
```

Verify from off-tailnet that unauthenticated MCP requests return 401. To
withdraw public access, run `tailscale funnel --https=443 off` and
`systemctl --user disable --now beads-hub-public.service`. Deploying without the
opt-in flag also stops and disables the public unit. Funnel is a separate
operator action. Remove any existing hub Funnel mapping before returning to a
private release.

Both JavaScript listeners close stalled HTTP headers after 10 seconds, close
idle keep-alive connections after 5 seconds, and return HTTP 408 if the request
body takes more than 10 seconds. The rate limit is 240 requests per client and
2,400 per listener per minute. Keep the listeners on loopback. The client budget
relies on Tailscale Serve/Funnel replacing `X-Forwarded-For` with the source IP,
so keep direct access to the loopback listener restricted to trusted code on the
host.

## Upgrading an existing hub

Before switching releases, disable any retired browser unit with
`systemctl --user disable --now beads-hub-board.service`, remove its unit file
from `~/.config/systemd/user`, run `systemctl --user daemon-reload` and remove
its Serve route after verifying the destination. Retire its token.

Stage a fresh 32-byte hex bearer on each client in
`~/.config/beads-hub/<name>.gateway.token` (0600). In the hub's 0600 `cli.json`,
use one entry per machine keyed by name, with `sha256` (digest of the bearer
without the newline) and `tools` (allowed operation names from `hub/cli.js`,
including `context`). The installer registers these automatically on new setups.
Reinstalling preserves restricted scopes. Use `previous_sha256` temporarily for
the old credential during a live rotation. Optionally pin running legacy
heartbeat workers with a `holders` map from issue ID to the existing full
machine-qualified holder. Remove pins when leases end.

Test the new credentials through 10443 before redirecting 10000 to the service
socket. Reconnect and check every client, including active claims. Only then
remove old client entries from `core-tokens`, drop previous digests and retire
old client files. Never restore direct Serve access to core during rollback. Use
a gateway-capable release. CLI writes get their actor or comment author from the
machine token. Lease operations can additionally identify concurrent sessions
within that machine. Metadata is descriptive, not proof of identity. Issue
delete and sweep have no gateway routes.

## CLI and automation clients

Set `BEADS_HUB_SSH_TARGET` and `BEADS_HUB_HOST`, then run
`scripts/connect-machine.sh <name>` and `bdh ready`. The wrapper pins the
project and uses the machine's gateway token. Assign a specific issue with
`bdh update <id> --status in_progress --assignee <client-name>`, record
decisions and PR links with `bdh comments add <id> "<note>"`, and close with
`bdh close <id> --reason "<outcome>"`. Use `npm run hub:status` for the queue
and PRs. Set `BD_BIN` if your verified CLI is installed under another name. Its
blocked section shows explicitly blocked issues. Ready work excludes issues with
active dependencies. Automation sends JSON and its bearer to
`https://<hub-dns-name>:10443/tools/<tool>` via POST. For example,
`/tools/ready` accepts `{"limit":5}`. The registry key is its actor.

Run `bdh setup` inside each checkout. It adds hub guidance to `AGENTS.md` and
installs Claude Code and Codex session-start and compaction hooks, once each.
Review the files before committing, then restart the agent (in Codex, trust the
hooks with `/hooks`). Never run plain `bd setup` there: upstream hooks route
agents to the checkout's local `.beads` database. Put Node.js, Python 3 and
`$HOME/.local/bin` on the agent's PATH.

`bdh health` reads one ready item and reports access, versions and metrics. Use
`bdh self-check --verbose` for all scopes. Write means issue updates.

`connect-machine.sh` also installs two helpers:

- `beads-task-hook start` claims the task in `BEADS_TASK` when a session starts,
  for example `BEADS_TASK=hub-abc codex "<prompt>"`. Register it as a
  `SessionStart` hook. It never blocks or fails the session.
- `beads-close-merged [--dry-run]` closes open tasks whose linked pull requests
  have all merged. Link one with `bdh update <id> --set-metadata pr=123`, plus
  `repo` or `BEADS_DEFAULT_PR_REPO`. Run it from one always-on machine.

## Read-only graph access

The v1.4.0-rc.4 HTTP client refuses the reads behind `bd graph --all`,
`bd graph <epic>` children and `bd swarm status`. Viewers use stock `bd` in
server mode against Dolt instead, as the SELECT-only user `beads_ro`. Writes
stay on the HTTP client and fail here with Dolt error 1142.

On the hub host, once:

```bash
umask 077
openssl rand -hex 24 > ~/.config/beads-hub/dolt-readonly-password
export DOLT_ROOT_PATH="$HOME/.local/state/beads-hub/dolt-config"
pw=$(cat ~/.config/beads-hub/dolt-readonly-password)
~/services/beads-hub/bin/dolt --host 127.0.0.1 --port 18130 --no-tls -u root -p "" sql -q \
  "CREATE USER IF NOT EXISTS 'beads_ro'@'%' IDENTIFIED BY '$pw'; GRANT SELECT ON beads_hub.* TO 'beads_ro'@'%';"
sudo tailscale serve --bg --tcp=13306 tcp://127.0.0.1:18130
```

The grant lives in the Dolt privileges file, so releases keep it. Tailscale
forwards from loopback, which is why the user's host is `%`. Revoke with
`DROP USER 'beads_ro'@'%'` and `sudo tailscale serve --tcp=13306 off`.

On a client, copy the password to a mode 0600 file and wrap the v1.3.4 CLI,
which matches the server schema. Use a workspace outside all repositories with a
server-mode `metadata.json` naming host, port 13306, `beads_hub`, the hub
project ID and `"dolt_server_user": "beads_ro"`.

```bash
export BEADS_DIR="$HOME/.local/share/beads-hub/readonly/.beads"
export BD_BACKUP_ENABLED=0 BEADS_DOLT_SERVER_MODE=1 BEADS_DOLT_AUTO_START=0
export BEADS_DOLT_SERVER_HOST='<hub-dns-name>' BEADS_DOLT_SERVER_PORT=13306
export BEADS_DOLT_SERVER_DATABASE=beads_hub BEADS_DOLT_SERVER_USER=beads_ro
export BEADS_DOLT_PASSWORD="$(cat ~/.config/beads-hub/dolt-readonly-password)"
bd graph --all --html > graph.html
bd swarm status <epic-id>
```

v1.3.4 ignores `BEADS_DOLT_PASSWORD_COMMAND`, so set the password itself.

For a live tree, board and dependency view, run
[b9s](https://github.com/vanderheijden86/b9s) from the same workspace with the
same environment. It takes the user from `metadata.json`, not
`BEADS_DOLT_SERVER_USER`, and falls back to `root`. It sends the password only
to endpoints listed in `B9S_TRUSTED_DOLT_ENDPOINTS`, so set that to
`<hub-dns-name>:13306`. Its writes fail with the read-only user.

## ChatGPT and Claude

Use [approval codes](#approval-codes-for-people-agents-and-apps) on the
installer listener. Allowlist the exact callback URI displayed by the connector.
OAuth uses automatic registration and the owner's approval. No GitHub login is
needed.

1. In ChatGPT developer mode create a custom app, or add a custom connector in
   Claude. Use OAuth and automatic registration. Enter
   `https://<host>/household/mcp` for household or `https://<host>/mcp` for
   work. Connect each space separately.
2. Keep the connection tab open. On the owner's device with Tailscale on, open
   the alert or private `https://<host>:10000/admin` page. Match the space and
   12-character code. Review the requested tools and approve only those needed.
3. Return to the connection tab, wait for consent and select **Allow**. The
   server assigns the actor and checks the grant on every call. Refresh the
   connector's tools after an update. Reconnect and approve again to add
   permissions to an existing grant.

Under **Phone alerts**, enable ntfy.sh if desired. With ntfy installed, use
**Subscribe on this phone** or scan the locally generated QR code on another
device. If the phone does not handle
[ntfy links](https://docs.ntfy.sh/subscribe/phone/#ntfy-links), expand manual
setup and enter the topic in ntfy. Keep the topic and QR private. Send a test
alert to verify delivery.

## Revocation and recovery

Replace `automation.json` atomically with the revoked entry removed. The gateway
reads both registries for every request. Revoke a CLI machine with
`scripts/disconnect-machine.sh <name>` or atomically remove its entire
`cli.json` entry. For code-approved OAuth, revoke the saved grant on the private
admin page and disconnect the connector. Only the standalone GitHub listener
uses a GitHub OAuth App grant.

In `~/.local/state/beads-hub/dolt/beads_hub`, inspect `dolt log` and
`dolt diff <parent> <commit>`. Correlate issue history with the gateway journal.
On the hub host, export
`DOLT_ROOT_PATH="$HOME/.local/state/beads-hub/dolt-config"` for backup, restore
and revert commands, or configure a Dolt author separately on a recovery
machine. Prefer a compensating edit if that will preserve later work. For a Dolt
revert, take a fresh backup, stop the timer and entry services, wait for the
backup unit, then stop Dolt. Rehearse `dolt revert <commit>` on a restored copy
before applying the inverse commit. Restart Dolt, entry services and timer, then
check the affected issue and dependencies.

Nightly snapshots are retained for 30 days under
`~/.local/share/beads-hub/backups`. Copy them off-host for host-loss recovery.
Back up workspace metadata separately to preserve the project ID and keep
secrets in your secret store. Rehearse in a temporary directory with
`dolt backup restore file:///absolute/path/to/snapshot beads_hub`. Verify
history and issue counts. For production restore, pause as above, move the old
database aside, put the verified `beads_hub` directory in its place and retain
workspace metadata. Start services and check the project ID and queue before
reopening ingress. Keep the displaced directory until verified.

## Cutover

Pick a quiet window and inventory open work. Stop legacy writers before
archiving the old database and JSONL exports together. Verify the archive
independently. Recreate agreed active issues in the fresh hub with their
historical IDs in the notes, link in-flight PRs, then restore dependencies
between the new IDs. Switch the claim workflow after the CLI and connectors pass
smoke checks. Preserve installed Git hooks and local paths. Configure the hub in
agent shells independently of legacy Beads maintenance and verify a normal
commit and checkout in a disposable worktree before retiring it.

### Caller attribution

For ordinary `bdh create` and `bdh new` commands, the client stores the
configured machine name in `metadata.created_via.machine`. It adds the caller
and session when the environment identifies Codex or Claude. Other tools and
services can set `BEADS_CALLER` and optionally `BEADS_CALLER_SESSION`. Set these
explicitly when launching one agent inside another. Existing issues claimed with
`bdh update ID --claim` record `metadata.claimed_via`; machine lease ownership
is unchanged. Read attribution with `bdh show ID --json`. A leased claim starts
one detached heartbeat per bead and actor; the worker refreshes the lease once a
minute while the nearest agent ancestor is alive. Shell claims follow the parent
shell.

## Optional public CLI installation

Reserve Funnel port 443 for either this installer or the OAuth MCP service. Keep
Serve port 10000 private and mapped to the service socket as shown above. On
upgrade, repeat the port 10000 command after deployment. Keep the configuration
directory mode 0700. TCP approval attempts are refused. Only Tailscale Serve may
supply the Tailscale-User-Login header there. Protect the service account. Never
forward a public proxy to that port.

Create a mode 0600 `~/.config/beads-hub/enroll.json` with the hub DNS name and
the owner's exact Tailscale login. Initialize `cli.json` to `{}` with mode 0600
only if it does not exist. Deploy normally, then enable the separate listener.

```json
{ "host": "hub.example.test", "owner": "operator@example.test" }
```

```sh
tailscale funnel --bg --https=443 http://127.0.0.1:18135
```

Give clients the command in the README with your HTTPS host substituted. Set
`BEADS_CLIENT_NAME` to override the hostname. The client needs Bash, curl, tar
and standard macOS or Linux utilities on arm64 or x86-64. Install Python 3 for
attribution, Node.js for setup hooks and sha256sum or shasum for verification.
The client generates its own key. The approval queue holds its digest and
proposed name. Links expire after ten minutes or on gateway restart. The owner
checks the code on a signed-in tailnet device before approving the new client.
An interrupted install can resume with the same key. Revoke on the hub using
`scripts/disconnect-machine.sh <client-name>` and remove the corresponding
gateway token on the client before enrolling again. To disable public CLI
access, turn off the 443 Funnel, move enroll.json aside and restart the
automation service. Existing private access remains available.

## Cloud containers

Use one identity per trusted environment. Every job with the secret can read
shared tasks and update them under that name. Normal client scopes apply,
without delete or sweep. Keep the secret away from untrusted jobs.

1. Set `BEADS_HUB_HOST` and run `scripts/join.sh cloud ./cloud.key` on a trusted
   machine. Match the code on the private owner page. Approve the work CLI
   scopes the job needs. The server assigns a unique cloud name.
2. Use the environment's secret settings to save the contents of `./cloud.key`
   without the trailing newline as `BEADS_CLOUD_TOKEN`. Use a secure file input.
   Never print the key, paste it in chat or include it in a startup script. In
   the same settings change, set `BEADS_HUB_HOST` to the hub DNS name and put
   `$HOME/.local/bin` on PATH for sessions. Alternatively the setup script can
   write the nonsecret DNS name to `~/.config/beads-hub/host` without reading
   the key. Keep the hostname out of Git. Use only trusted checkouts and enable
   their hooks. Run the current `bdh setup` once per project and commit the
   generated hook files, including `.claude/hooks/beads-cloud.py` used by both
   agents. SessionStart launches a detached installer. The first prompt may
   appear before installation finishes. Missing tokens and existing
   installations skip bootstrap. Failed downloads retry on the next session
   start. When the portable installer changes, refresh the SHA-256 in the
   generator and regenerate the project hooks.
3. Check `bdh health` in a fresh container. A rejected secret stops installation
   without asking for approval. On the hub run
   `./scripts/disconnect-machine.sh <assigned-name>` to revoke all copies, then
   remove the environment secret. Other identities keep working.

## Verify the installer

Use the owner’s DNS name and the SHA-256 below. This checks the host-independent
installer before running it. The installer checks the upstream archive
separately. Helper files come from the trusted hub over authenticated HTTPS and
are outside the installer digest.

```sh
export BEADS_HUB_HOST=hub.example.test
(
  set -eu
  file=$(mktemp)
  trap 'rm -f "$file"' EXIT
  curl -qfsS "https://$BEADS_HUB_HOST/install/v2" -o "$file"
  if command -v sha256sum >/dev/null; then set -- sha256sum; else set -- shasum -a 256; fi
  printf '%s  %s\n' f147f2fc51f796a00bb75741b0f5ff66d0ef8387dd627fcebf0021b386ae109e "$file" | "$@" -c -
  bash "$file" --dry-run
)
```

Replace `--dry-run` with `--no-wait` for unattended installs. Exit 75 prints
`status=pending machine=... approval_url=... match_code=...` on stdout. Give the
line to the owner. Only the owner opens the link on Tailscale port 10000. Rerun
the same command after approval. Repeated requests keep the original deadline.
Changing the proposed name replaces the previous link. If the name is taken,
choose a unique `BEADS_CLIENT_NAME`. An expired link or gateway restart requires
a new link. Keep the pending key private.

Allow outbound HTTPS on port 443 to the hub and, for binary downloads,
`github.com` and `release-assets.githubusercontent.com`. A proxy 403 can mean a
host is missing from a cloud environment's allowlist. Existing private clients
can also use port 10000. Set `export PATH="$HOME/.local/bin:$PATH"`.
Installation disables anonymous bd metrics for the local user. The supported
pair is core 1.3.4 and client 1.4.0-rc.4. The older CLI lacks `connect`. The
gateway reads the deployed core version at startup. A mismatch fails
`bdh self-check`. Redeploy the pinned core and rerun the installer.

## Optional household board

The tailnet gateway serves a second Beads database on a separate authenticated
loopback core. Each board has its own registry. Grant a front door one fresh key
per board. Use the same actor name across registries if needed. Never copy a key
between boards. The server chooses the project, upstream token and actor.
Tailnet household access needs no public listener, enrollment or OAuth changes.

For [ChatGPT and Claude](#chatgpt-and-claude), provision this board first, then
restart automation. The installer listener exposes the household resource when
the board is configured and code approval is enabled. A work token cannot access
household or vice versa. The separate standalone GitHub listener requires
`BEADS_PUBLIC_HOUSEHOLD=1` in `hub.env` to expose this resource.

Provision once on the service host with Dolt running. Check the new paths and
database are unused. In a fresh Bash shell as the service user run

```bash
set -eC
umask 077
config="$HOME/.config/beads-hub"
state="$HOME/.local/state/beads-hub"
test ! -e "$state/dolt/beads_household"
mkdir "$state/household"
cd "$state/household"
git init -q
"$HOME/services/beads-hub/bin/bd" init --server --external --server-port 18130 \
  --skip-hooks --skip-agents --prefix home --database beads_household
openssl rand -hex 32 > "$config/household-token"
printf '{}\n' > "$config/household.json"
```

Deploy normally. The release probes the second core and both gateway routes.
Backups include the second database under `household` beside the work snapshot.

Give each front door a unique actor and a random 32-byte bearer (64 hex
characters). Store the bearer in the front door's secret store. Keep the core
token on the hub. Put only the SHA-256 digest of the bearer text without a
newline in the mode 0600 `household.json` registry. For example

```json
{
  "kitchen": {
    "sha256": "<64 lowercase hex characters>",
    "tools": [
      "add",
      "list",
      "done",
      "plan_meal",
      "shopping_list",
      "edit",
      "reopen"
    ]
  }
}
```

Limit the tools array as needed. To revoke one actor, run the following in
`~/.config/beads-hub` as the sole writer. Both routes recheck every request.

```bash
(umask 077 && tmp=$(mktemp ./household.XXXXXXXX) && jq 'del(.kitchen)' household.json > "$tmp" && mv "$tmp" household.json)
```

Call `https://<host>:10443/household` from a trusted backend with tailnet
access. Send `Authorization: Bearer <key>` and JSON on every POST. Keep the key
out of browser code. Use Streamable HTTP MCP at `/mcp` or send the arguments
directly to `/tools/<name>` under that base.

| Tool          | Example arguments                                                              |
| ------------- | ------------------------------------------------------------------------------ |
| add           | `{"title":"Milk","shopping":true}` (omit shopping for a to-do)                 |
| add           | `{"items":["Milk","Eggs","Bread"],"shopping":true,"idempotency_key":"trip-1"}` |
| list          | `{"kind":"shopping","status":"open","search":"milk"}`                          |
| done          | `{"id":"home-abc"}`                                                            |
| done          | `{"title":"Eggs"}`                                                             |
| edit          | `{"id":"home-abc","title":"Rye bread"}`                                        |
| reopen        | `{"id":"home-abc"}`                                                            |
| plan_meal     | `{"date":"2027-01-03","title":"Soup","ingredients":["Carrots"]}`               |
| shopping_list | `{}`                                                                           |

For both lists, pass `next_cursor` back as `cursor` until absent, including
after an empty filtered page. Shopping entries with an `id` can be marked done
individually. Ingredients with a `meal_id` disappear when that meal is done.
List defaults to open. Filter by status (open or closed), kind (todo, shopping
or meal) and case-insensitive text in titles or descriptions. Done closes
without deleting. An exact title ignores case and must match one open item. For
multiple matches, ask which candidate and pass its ID.

Add takes one title or 1–40 titles in a single transaction. For add and
plan_meal use a fresh optional `idempotency_key` per request. Retrying identical
input as the same actor returns the original receipt, even after edits. Changed
input conflicts. Without a key, check the list after an uncertain write before
retrying.

## Approval codes for people, agents and apps

Run `BEADS_HUB_HOST=hub.example.test scripts/join.sh app ./app.key` (or
substitute `person` or `agent`). Keep the key file private. Match the 12
characters on the owner's Tailscale device within ten minutes. Select only the
needed tools under each space. Use the file contents as a bearer on the private
tool routes. No CLI scopes are issued for these clients. Machine installers and
cloud keys use work CLI scopes.

For OAuth with code approval on the installer listener, add an exact
`redirect_uris` array to enroll.json, for example
`["https://chatgpt.com/connector_platform_oauth_redirect"]`. Supply a fresh
private hex signing secret (32 random bytes, mode 0600) in `oauth-signing-key`
before restarting automation. Use a single public issuer. Keep the separate
GitHub listener off for this deployment. This mode uses `oauth/join.sqlite` and
requires no social provider. Connect to `/household/mcp` or `/mcp`, request a
code, match the space and code on the private page, approve the selected tools,
then wait for consent and select Allow. The subject, client and audience must
all match on each MCP call.

## Create a space

On the Linux hub, choose a unique lowercase alphanumeric name (2–20 characters,
starting with a letter), an unused loopback port from 18200 through 18299 and a
subset of the work tools. Check the slice budget first. Each new core has a 128
MiB ceiling. This command creates a new database, starts the service and
restarts automation, expiring pending requests.

```bash
cd ~/services/beads-hub/current
flock -n ~/services/beads-hub/deploy.lock ./node hub/create-space.js garden 18201 list ready create close
```

The example creates `beads_space_garden` with its own project and core
credential. No clients receive access automatically. Approve an app for selected
garden tools or connect OAuth to `/garden/mcp`. Private endpoints are
`/garden/tools/<tool>` and `/garden/mcp`. Work retains its root routes.
Household retains its five specialised tools. CLI keys remain work-only.

Inspect `systemctl --user status beads-hub-space@garden` and the private
`~/.local/state/beads-hub/spaces/garden` directory if creation fails. Keep
partial data for recovery. To narrow the toolset, edit the tools array in
space.json there and restart automation. Previously approved tools can become
active again if restored. The normal backup includes a separate
`beads_space_garden` snapshot. Older releases without space support cannot serve
or back up additional spaces.

## Approve on a phone

On the owner's Tailscale device, bookmark `https://<host>:10000/admin`. The
private Serve socket checks the original host and owner login. Form submissions
also require the same origin. Keep port 10000 off Funnel.

1. Open Phone alerts and select **Enable ntfy.sh** if you want to use that
   external service. The hub creates a random topic in the private configuration
   directory. Treat it as a password. Subscribe to that topic in the ntfy phone
   app using ntfy.sh. Use **Send test alert** to check delivery.
2. Tap the alert or open your bookmark. Match the 12 characters with the device
   requesting access. Deny unfamiliar requests. Select the space and tools, then
   approve. For OAuth, return to the requesting browser to finish.
3. Expand an entry under Saved grants to review access. To revoke the whole
   entry, tick the confirmation and press **Revoke**. The next request must
   authenticate again. After concurrent registry changes, refresh and recheck.

Alerts contain “Approval waiting” and the private admin URL. No identity, space,
approval link or code is sent. The service can observe timing and source
address. New requests share one alert per minute. Check the pending list
directly if notifications fail. Provider acceptance does not confirm delivery to
a phone. To disable alerts, move `ntfy-topic` outside the configuration
directory and keep it private.
