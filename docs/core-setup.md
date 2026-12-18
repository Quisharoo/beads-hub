# Core setup

The shortest path from nothing to a working hub and one enrolled client. It is
for someone who is not the hub's original owner. It covers Dolt, the core, the
gateway and `bdh`, and nothing else. Everything the owner's own estate adds is
listed under [Optional extras](#optional-extras) and can wait.

Only joining someone else's hub? Skip this page and use the
[quickstart](quickstart.md).

## What you need

| Need                    | Detail                                                                                                                     | Status                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Hub host OS             | Linux with a systemd user manager. `deploy.sh` exits on any other OS.                                                      | Verified (code)                              |
| Lingering               | Run `loginctl enable-linger <user>` once. Without it user services stop at logout and do not start at boot.                | Needed by systemd; the runbook never says so |
| Tailscale               | Required today on the hub host. See [Tailscale](#tailscale-is-required-today).                                             | Verified (code)                              |
| Tools on the hub        | Node.js 22.16+, npm, jq, curl, flock, patch, Go 1.26.5+ with toolchain downloads, git, and `gh` only if you list consumers | Verified (code)                              |
| Binaries                | Beads v1.4.0 `bd` and Dolt v2.7.5 `dolt` at `~/services/beads-hub/bin/`. Deploy checks both versions exactly.              | Verified (code)                              |
| A checkout of this repo | On `main`, with its `origin` URL equal to `BEADS_RELEASE_ORIGIN`.                                                          | Verified (code)                              |
| Memory                  | The units are capped at 1152 MiB together in `hub/units/beads-hub.slice`. See below.                                       | Cap verified; host floor not measured        |
| CPU architecture        | The runbook lists amd64 binaries only. See below.                                                                          | arm64 hub not verified                       |

**Memory.** The three core services share `MemoryMax=1152M` in
`beads-hub.slice`: Dolt 768M, core 256M, gateway 128M. Those are ceilings, not
measured use. Nobody has measured the minimum host RAM. Release preparation
(`npm ci`, the gateway tests and a Go build of the core) runs in your deploy
shell, not in the slice, so size the host for that peak too. A host with less
than 2 GiB is untested here.

**arm64.** The client installer supports arm64 and x86-64 on macOS and glibc
Linux, with pinned checksums for each. For the hub, the runbook names Linux
amd64 `bd` and `dolt` downloads. The core is built from source, so it should not
care about architecture. Nobody has run a hub on arm64 here. Treat it as
unverified.

## Tailscale is required today

- `deploy.sh` runs `tailscale status --json` and refuses to deploy unless the
  node's DNS name matches `BEADS_EXPECTED_HOST`.
- Machine approval reads Tailscale's identity header on port 10000.
- The private routes (10000, 10443) are Tailscale Serve mappings. The public
  installer (443) is a Tailscale Funnel.

There is no documented non-Tailscale front door (reverse proxy, TLS, owner login
for approvals). Bead hub-uqrf8 tracks that gap. Do not try to bolt one on from
this page.

## The core pieces

| Piece   | Unit                           | Port                       | Job                                                                    |
| ------- | ------------------------------ | -------------------------- | ---------------------------------------------------------------------- |
| Dolt    | `beads-hub-dolt.service`       | 18130 (loopback)           | The database.                                                          |
| Core    | `beads-hub-core.service`       | 18131 (loopback)           | The Beads HTTP API. Only the gateway talks to it.                      |
| Gateway | `beads-hub-automation.service` | 18133, 18135, `serve.sock` | Per-machine tokens, tool scopes, enrollment and approval, attribution. |
| `bdh`   | on each client                 | none                       | The command agents use. Installed by the hub's `/install`.             |

A default deploy also installs a backup timer and a reclaim timer. Backups write
to `~/.local/share/beads-hub/backups`. Reclaim returns stale claims to open.
Both belong to core operation.

Go to [Optional extras](#optional-extras) for every other timer.

## Credentials and config files

Everything below lives under `~/.config/beads-hub` on the hub host unless the
path says otherwise. That directory is mode 0700. Never paste a secret into chat
or a shell history; write each file directly with tracing off (`set +x`).

| Path                                                                        | Mode           | What it is for                                                                               | Created by                                              | Required                               |
| --------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------- |
| `~/services/beads-hub/bin/bd`, `dolt`                                       | 0755           | Pinned Beads and Dolt binaries.                                                              | You, step 1                                             | Yes                                    |
| `deploy.env`                                                                | 0600           | Hub DNS name, trusted release origin, optional safeguards.                                   | You, step 2                                             | Yes                                    |
| `gateway-token`                                                             | 0600           | The gateway's bearer for the core. 64 hex characters.                                        | You, step 3                                             | Yes                                    |
| `core-tokens`                                                               | 0600           | The core's token file. One line holding the same token as `gateway-token`.                   | You, step 3                                             | Yes                                    |
| `automation.json`                                                           | 0600           | Scoped tokens for automation clients. Use `{}` until you have one.                           | You, step 3                                             | Yes                                    |
| `enroll.json`                                                               | 0600           | Hub DNS name and the owner's exact Tailscale login. Turns on `/join`, `/install`, approvals. | You, step 4                                             | Yes, to enroll any client              |
| `cloud-hook-repos`                                                          | 0600           | Repos that use the cloud hook, one `owner/repo` per line. May be empty.                      | You, step 4                                             | Yes, once `enroll.json` exists         |
| `cli.json`                                                                  | 0600           | Registry of enrolled machines: SHA-256 of each token and its scopes.                         | You create `{}` (step 4); approvals and installers edit | Yes, to enroll any client              |
| `dolt-credentials`                                                          | 0600           | Dolt `root` password. This file is its only copy.                                            | First deploy                                            | Created for you. Back it up.           |
| `~/.config/beads/credentials`                                               | link           | Lets Beads read `dolt-credentials`.                                                          | First deploy                                            | Created for you                        |
| `serve.sock`                                                                | socket         | The private gateway socket that Tailscale Serve maps to port 10000.                          | Gateway at start                                        | Created for you                        |
| `policy.json`                                                               | 0600           | Write rules, such as `{"require_acceptance": true}`.                                         | You                                                     | Optional                               |
| `conventions.md`                                                            | 0600           | Labels and priorities served by `bdh conventions`.                                           | You, from `hub/conventions.md.example`                  | Optional                               |
| `oauth-signing-key`                                                         | 0600           | Signs OAuth tokens for chat apps and the standalone GitHub listener.                         | You                                                     | Optional, chat apps only               |
| `github-client-secret`, `hub.env`                                           | 0600           | The standalone GitHub OAuth listener (`--enable-public`).                                    | You                                                     | Optional, not needed for the core path |
| Deploy signers (`BEADS_DEPLOY_GNUPGHOME` or `BEADS_DEPLOY_ALLOWED_SIGNERS`) | operator-owned | Keys that auto-deploy trusts on `main`.                                                      | You                                                     | Needed only for auto-deploy            |

Client side, under `~/.config/beads-hub` on each enrolled machine: the hub name
in `host` and a per-machine gateway token. The installer creates both with your
home directory's permissions and never asks you to write them. Each machine
generates its own key, and nothing sends it to a hub that did not issue it.

## Steps

1. **Prepare the host.**
   - Enable lingering: `loginctl enable-linger "$USER"`.
   - Join the host to your tailnet. Note its DNS name without the trailing dot.
     Funnel needs a tailnet policy that allows it and HTTPS certificates.
   - Install the tools in the table above.
   - Download Beads v1.4.0 and Dolt v2.7.5 for your platform, verify the
     upstream checksums, and put the binaries at `~/services/beads-hub/bin/bd`
     and `~/services/beads-hub/bin/dolt`.
   - Clone this repository and switch to `main`.

2. **Write `deploy.env`.** Create the directory
   (`install -d -m 700 ~/.config/beads-hub`), copy
   [deploy.env.example](../hub/deploy.env.example) and keep only two settings
   for now. Use literal assignments with no quotes, mode 0600.

   ```sh
   BEADS_EXPECTED_HOST=<this node's tailnet DNS name>
   BEADS_RELEASE_ORIGIN=<the exact origin URL of your checkout>
   ```

   Delete or leave commented every other line. `deploy.sh` rejects unknown
   settings.

3. **Write the tokens.** With tracing off, from the hub host:

   ```sh
   set +x; umask 077; cd ~/.config/beads-hub
   token=$(openssl rand -hex 32)
   printf '%s\n' "$token" > gateway-token
   printf '%s\n' "$token" > core-tokens
   printf '{}\n' > automation.json
   unset token
   ```

4. **Turn on enrollment.** Write `enroll.json` with your hub's DNS name and your
   exact Tailscale login (what `tailscale status` shows for you). Create the
   other two files empty:

   ```sh
   printf '{ "host": "hub.example.test", "owner": "you@example.test" }\n' > enroll.json
   printf '{}\n' > cli.json
   : > cloud-hook-repos
   chmod 600 enroll.json cli.json cloud-hook-repos
   ```

5. **Deploy.** Follow the deploy block in the
   [runbook, step 3](beads-hub.md#private-first-release). In short:

   ```sh
   cd <your checkout>
   git switch main && git fetch origin main
   release_sha=$(git rev-parse origin/main)
   git show "$release_sha:hub/deploy.sh" | bash -s -- deploy "$release_sha"
   ```

   The deploy installs dependencies, runs the gateway tests, builds the core,
   starts the services, takes a backup and health-checks everything. It rolls
   back on a failed check. If it stops with exit 3, a Beads schema migration
   needs your consent; read the runbook before rerunning with `--migrate`.

6. **Add the private routes and the installer route.**

   ```sh
   sudo -n tailscale serve --bg --https=10000 "unix:$HOME/.config/beads-hub/serve.sock"
   sudo -n tailscale serve --bg --https=10443 http://127.0.0.1:18133
   tailscale funnel --bg --https=443 http://127.0.0.1:18135
   tailscale serve status
   ```

   Check from off the tailnet that 10000 and 10443 are unreachable.

7. **Enroll the first client.** On the client machine, run the install block
   from the [client guide](client.md) with `BEADS_HUB_HOST` set to your hub's
   DNS name. It exits 75 and prints an approval line. Open the link on a
   Tailscale device signed in as the `owner` in `enroll.json`, match the
   12-character code within ten minutes, and approve the work scopes. Run the
   same block again.

8. **Check it.** On the client, run `bdh health`. Look for `connected=true` and
   `read=ok`. Then run `bdh setup` in a project, create a task with
   `bdh create --silent "<title>" --acceptance "<done when>"`, and close it with
   `bdh close <id> --reason "<outcome>"`. Add `{"require_acceptance": true}` to
   `policy.json` if you want the hub to insist on that.

On a machine you can reach over SSH, `scripts/connect-machine.sh <name>` is an
alternative to step 7. See
[private network install](client.md#private-network-install).

## What a default deploy also starts

A default deploy enables more timers than the core needs. Each one exits 0 when
its config is absent, but they still run. Disable what you do not use.

| Timer                          | Without its config                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `beads-hub-gate-alerts.timer`  | Logs the files it needs and sends nothing.                                                           |
| `beads-hub-handoff-wake.timer` | Logs that `handoff-wake.json` is missing and exits 0.                                                |
| `beads-hub-ops-sync.timer`     | Prints "ops-sync is not configured" and exits 0. It runs `/usr/bin/python3`.                         |
| `beads-hub-weekly.timer`       | Skipped unless `ops.json` exists.                                                                    |
| `beads-hub-autodeploy.timer`   | Checks `origin/main` every five minutes. Refuses to deploy until you name signers, and files a bead. |

Each deploy re-enables the timers its release ships, so a disable lasts only
until the next deploy. For auto-deploy and its signing keys, see
[the runbook](beads-hub.md#private-first-release), step 3.

## GitHub Actions as a client

The client guide documents only Claude Code cloud sessions
([Cloud containers](client.md#cloud-containers)), whose session hook installs
`bdh`. It has no tested recipe for a GitHub Actions runner, which has no session
hook and is not on your tailnet. This page does not invent one. What the code
supports: a cloud key from `scripts/join.sh cloud ./cloud.key` is read from the
`BEADS_CLOUD_TOKEN` environment variable by the installer without further
approval.

## Optional extras

None of these is needed for a working hub. Most belong to one owner's own setup.
Skip them until the core works.

| Extra                | What it is                                                                                                      | Where                                                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Dispatch             | Starts coding agents for ready work. **macOS launchd only today.** Nothing ships for Linux systemd or cron.     | [dispatch.md](dispatch.md), `ops/install-dispatch.sh`                                                                                |
| ops-sync             | A ten-minute job that syncs PRs, CI and incidents into beads. Needs `ops.json`.                                 | [Where the watch list lives](beads-hub.md#where-the-watch-list-lives), `ops/`                                                        |
| Auto-merge           | PRs from the owner merge themselves when checks pass. Armed by ops-sync, single author.                         | [Decision records](decisions/README.md)                                                                                              |
| Codex review         | An automated review gate on pull requests.                                                                      | [Decision records](decisions/README.md)                                                                                              |
| Decision inbox       | One GitHub issue per human decision, through a GitHub App and a private repo.                                   | [Human gate alerts](beads-hub.md#human-gate-alerts)                                                                                  |
| Handoff wake         | The hub POSTs to an agent's HTTPS webhook when work is handed to it.                                            | [Wake an agent](beads-hub.md#wake-an-agent-for-its-handoffs)                                                                         |
| Backup extras        | Off-host copies, the coach trace archive, host health incidents. Local backups already run in a default deploy. | [Revocation and recovery](beads-hub.md#revocation-and-recovery), [Host and backup incidents](beads-hub.md#host-and-backup-incidents) |
| Chat apps            | ChatGPT and Claude connectors over MCP. Needs `oauth-signing-key` and callback URLs in `enroll.json`.           | [ChatGPT and Claude](beads-hub.md#chatgpt-and-claude)                                                                                |
| Spaces and household | Separate databases for separate projects, and a household board.                                                | [Create a space](beads-hub.md#create-a-space), [Household](beads-hub.md#optional-household-board)                                    |
| Weekly report        | A weekly summary job.                                                                                           | [weekly.md](weekly.md)                                                                                                               |

The runbook mentions machines such as hel, the Pro and a NAS, a private inbox
repo and Better Stack. Those are the owner's own estate. Replace each with
yours, or leave it out.

## Not verified here

- Minimum host RAM, and release-preparation memory use.
- A hub on arm64.
- A hub with Tailscale replaced by anything else (not supported; hub-uqrf8).
- Any GitHub Actions client setup.
- That the optional timers stay quiet on a hub with none of their config, beyond
  reading their code.
