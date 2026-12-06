# Beads hub

Beads tracks shared agent tasks. The hub keeps its database outside the
checkout.

| Loopback listener | Service                | Ingress                |
| ----------------- | ---------------------- | ---------------------- |
| 18130             | Dolt SQL               | Tailnet TCP on 13306   |
| 18131             | Beads v1.3.4 HTTP      | Tailnet HTTPS on 10000 |
| 18132             | MCP and OAuth          | Funnel HTTPS on 443    |
| 18133             | Scoped automation HTTP | Tailnet HTTPS on 10443 |
| 18134             | Optional Beads browser | Tailnet HTTPS on 8446  |

Core tokens grant every upstream operation, including delete and sweep. CLI
actors are caller asserted. Restrict core access to trusted CLI clients with
tailnet grants. Use the automation gateway for scoped access and authenticated
attribution. The Dolt route is for the read-only `beads_ro` user; root stays
loopback-only.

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
| Backup     |      256M |      25% |
| Board      |      192M |      25% |

All units run in `beads-hub.slice` with a shared `MemoryMax=1344M` (1.3125 GiB).
The resident unit ceilings with the board enabled add up to 1344 MiB. A
concurrent backup shares that budget with the resident services.

## Local checks

Run `npm ci` from the checkout for development tools, then
`npm ci --prefix hub --ignore-scripts` for the gateway dependencies and
`(cd hub/board && npm ci --include=dev --ignore-scripts)` for the board patch
tests. Run `npm run all` for local checks. Releases install gateway dependencies
from `hub/package-lock.json`.

## Private first release

1. Install verified Linux amd64
   [Beads v1.3.4](https://github.com/gastownhall/beads/releases/tag/v1.3.4) and
   [Dolt v2.7.5](https://github.com/dolthub/dolt/releases/tag/v2.7.5) binaries
   at `~/services/beads-hub/bin/bd` and `~/services/beads-hub/bin/dolt`. Verify
   the upstream checksums. Confirm Node.js 22.16+ (24 LTS recommended), npm, jq,
   curl, flock and the systemd user manager are available. The release installs
   the locked hub package dependencies and runs its tests before activation.
   Before checking the pinned Dolt version, it disables update notices in the
   hub’s isolated Dolt config under `~/.local/state/beads-hub/dolt-config`.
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
   | `BEADS_HUB_CLI_<CLIENT>`        | One line per trusted CLI client in `core-tokens`                                              |
   | `BEADS_HUB_AUTOMATION_<CLIENT>` | Deliver to that client, store only the SHA-256 digest and its tool scope in `automation.json` |

   Use [automation.json.example](../hub/automation.json.example). Generate each
   token from at least 32 random bytes, hex encoded. Use an empty JSON object
   for automation until a client exists.

3. SSH to the hub host, then deploy manually from the beads-agent-control
   checkout on `main` with the canonical GitHub remote. The script fetches
   `origin/main` again before accepting the requested full SHA. The default
   starts Dolt, core, automation, a backup and the nightly timer. The public
   unit is installed, stopped and disabled. The optional board also defaults to
   off.

   ```bash
   cd ~/code/beads-agent-control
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
   sudo -n tailscale serve --bg --https=10000 http://127.0.0.1:18131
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
   failure restores the prior public unit state.

## Optional tailnet browser

Pass `--enable-board` as the release option on a deploy or rollback. Use it in
place of `--enable-public`. The release installs upstream beads-ui 0.12.6 from
the integrity-locked npm dependency with lifecycle scripts disabled. It restores
the frontend source from the installed package's source map, applies the
version-specific [patch](../hub/board/unsupported-http.patch), and rebuilds the
bundle with locked esbuild. A patch or build failure stops release preparation
before activation. The upstream MIT license stays in the package. The release
checks the Linux amd64 Beads 1.4.0-rc.4 archive against a pinned SHA-256 before
installing the separate board client. The core stays on Beads 1.3.4.

Deployment creates a dedicated board credential on the hub host and registers it
under the same lock used for core-token maintenance. The board client reads it
locally and connects to the loopback core API in a project-pinned workspace
under `~/.local/state/beads-hub/board-workspace`. Mutations use actor
`beads-board`. Disabling the unit preserves its local connection and credential
for the next opt-in.

After the unit passes its loopback health check, compare Serve and Funnel status
before and after adding the dedicated private route.

```bash
sudo -n tailscale serve status
sudo -n tailscale funnel status
sudo -n tailscale serve --bg --https=8446 http://127.0.0.1:18134
sudo -n tailscale serve status
sudo -n tailscale funnel status
```

Open `https://<hub-dns-name>:8446/` and select **Issues** to list and edit hub
tasks. The board has no app login. Any device permitted to reach the route by
tailnet policy can edit or delete issues. The service checks the browser
WebSocket origin and accepts page requests on the configured host and local
health address. Keep this route tailnet-only.

When the core reports that it lacks `blocked.list`, the **Board** tab labels
dependency blockage as unavailable and keeps issues explicitly set to Blocked in
that lane. When the HTTP backend reports that it lacks epic eligibility, the
**Epics** tab lists epic records and labels progress and close eligibility as
unavailable. Other load errors still appear as errors. For edits made elsewhere,
reload the page to fetch fresh data. To remove the board route independently of
a release, run `sudo -n tailscale serve --https=8446 off`.

## Optional public MCP release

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

## CLI and automation clients

Use the checksum-verified
[v1.4.0-rc.4 CLI](https://github.com/gastownhall/beads/releases/tag/v1.4.0-rc.4)
or a later client verified against this server. The v1.3.4 CLI lacks `connect`.
Set up the client outside all repository worktrees.

```bash
client="$HOME/.local/share/beads-hub/client"
install -d -m 700 "$client"
git -C "$client" init -q
export BEADS_DIR="$client/.beads"
export BEADS_ACTOR=codex-your-pane
export BD_BACKUP_ENABLED=0
hub_dns_name='REPLACE_WITH_TAILNET_DNS_NAME'
export BEADS_HTTP_TOKEN_COMMAND="$hub_dns_name:10000=/absolute/path/to/token-helper"
(cd "$client" && bd connect "https://$hub_dns_name:10000" --expect-project-id '<hub-project-id>')
bd ready
```

The token helper prints only the client bearer. Set a distinct actor per
parallel pane. Assign a specific issue with
`bd update <id> --status in_progress --assignee <client-name>`, record decisions
and PR links with `bd comments add <id> "<note>"`, and close with
`bd close <id> --reason "<outcome>"`. Use `npm run hub:status` for the queue and
PRs. Set `BD_BIN` if your verified CLI is installed under another name. Its
blocked section shows explicitly blocked issues. Ready work excludes issues with
active dependencies. Automation sends JSON and its bearer to
`https://<hub-dns-name>:10443/tools/<tool>` via POST. For example,
`/tools/ready` accepts `{"limit":5}`. The registry key is its actor.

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

- In ChatGPT, enable developer mode where the workspace supports custom MCP
  writes. Create a custom app with the configured public origin with `/mcp`
  appended. Choose OAuth and automatic registration. Add the exact ChatGPT
  callback URI shown for the connection to the proxy redirect allowlist, then
  authenticate as the configured GitHub owner and approve.
  [ChatGPT MCP settings](https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta)
- In Claude, open **Customize → Connectors → Add custom connector** and enter
  the same URL. Choose **Sign in now** and **Register automatically**. Finish
  GitHub login and consent, then enable the connector in conversation.
  Organisation owners start in **Organization settings → Connectors**.
  [Claude custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- The actor defaults to the authenticated OAuth registration ID with an `oauth-`
  prefix. Use separate disposable test calls and their journal entries to
  identify the registration IDs. Map them to labels such as `chatgpt` or
  `claude-web` in `BEADS_OAUTH_CLIENT_LABELS`, and restart the public service. A
  reconnect can register a new ID.

## Revocation and recovery

Replace `automation.json` atomically with the revoked entry removed. The gateway
reads it for every request. Atomically remove a CLI token from `core-tokens`,
keeping the gateway token. Beads reloads within about a second and retains the
last valid non-empty file. For OAuth, disconnect the connector and revoke the
GitHub OAuth App grant to invalidate its GitHub sessions.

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
is unchanged. Read attribution with `bdh show ID --json`.
