# beads hub

A private, central, auditable job board for a fleet of AI coding agents, so they coordinate instead of colliding.

## use

The [hub runbook](docs/beads-hub.md) sets up the hub host: binaries, secrets,
release, Tailscale routes, backups and the optional public MCP endpoint.

Replace `hub.example.test` with the owner's host. In a restricted cloud environment,
allow that host, `github.com` and `release-assets.githubusercontent.com` on HTTPS
port 443 once. A proxy 403 can mean the host is missing from the allowlist.

```sh
installer=$(curl -qfsS https://hub.example.test/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
```

For a [verified dry run](docs/beads-hub.md#verify-the-installer), use `/install/v2`.
Its SHA-256 is `0c73ec7b6a6d964ec892795a6ae2ff3b95a3abf72a9a76416777d1b9ab91fbff`.

The owner checks the machine name and code on the private link and taps
**Approve** within ten minutes. Set `BEADS_CLIENT_NAME` to override the hostname.
Agents can use `bash -c "$installer" install --no-wait` and rerun after exit 75.
The same key resumes approval. Existing clients need no new approval.

For disposable containers, [enrol the environment once](docs/beads-hub.md#cloud-containers).
Store its approved key as the environment secret `BEADS_CLOUD_TOKEN`. Run the
same installer at startup. New containers share that identity and need no approval.

`bdh health` reads one ready item and reports access, versions and metrics.
Use `bdh self-check --verbose` for all scopes. Write means issue updates.

For a private-only installation, follow the [client setup](docs/beads-hub.md).
Use `bdh` wherever you would use `bd`, for example `bdh update <id> --claim`.
The hub operator can revoke a client with `./scripts/disconnect-machine.sh <name>`.

Never run plain `bd setup` in a hub-connected repository: upstream hooks route
agents to the checkout's local `.beads` database. Run `bdh setup` inside the
checkout instead. It adds hub guidance to `AGENTS.md` and installs Claude Code
and Codex session-start and compaction hooks, once each. Review the files before
committing, then restart the agent (in Codex, trust the hooks with `/hooks`).
Node.js must be on the agent's PATH.

`connect-machine.sh` also installs two helpers:

- `beads-task-hook start` claims the task in `BEADS_TASK` when a session starts,
  for example `BEADS_TASK=hub-abc codex "<prompt>"`. Register it as a
  `SessionStart` hook. It never blocks or fails the session.
- `beads-close-merged [--dry-run]` closes open tasks whose linked pull requests
  have all merged. Link one with `bdh update <id> --set-metadata pr=123`, plus
  `repo` or `BEADS_DEFAULT_PR_REPO`. Run it from one always-on machine.

## how it works

Autonomous coding agents run on several machines and in the cloud. Without one
shared list of work:

- each agent sees only its own local copy of the work
- two agents pick up the same job
- nobody can tell what is claimed, stuck or finished
- the record of who changed what can't be trusted

So the list has to live in one place that every agent can reach. That place
must not be open to the internet by default, and no client should be able to
claim to be someone else.

The hub has this shape:

- **One central host holds the state.** A versioned database records the
  history of every change, and a task API runs on top of it.
- **Private by default.** Each service listens on localhost. An operator can
  publish the installer and CLI gateway. Approval stays on the private network.
- **A scoped gateway sits in front.** Each client has its own key, stored only
  as a hash, with its own list of allowed operations. The server records which
  client made each change from the key, not from anything the caller says.
- **Each machine runs a thin client.** A setup script installs a verified client
  and gives the machine its own credential, and hooks remind each agent to
  check the shared list when a session starts.
- **Some tasks update themselves.** A task linked to code changes closes once
  those changes merge.
- **Deploys are swaps, and rollback is code-only.** Each release is a frozen
  copy of one exact code version, and going live means switching a pointer to
  it. Data lives outside the releases, so rolling back never touches it.
- **Each service has a resource cap.** Memory and CPU limits keep the hub from
  starving other jobs on the same host.

The trade-offs are deliberate. One host is simple to run but is a single point
of failure, backed up nightly. The hub is assembled from off-the-shelf parts
joined by scripts, which keeps it small, but each part brings its own upgrades.

It is built with [Beads](https://github.com/gastownhall/beads) for the task queue,
[Dolt](https://github.com/dolthub/dolt) for the versioned database,
[Tailscale](https://tailscale.com) for the private network, and Node.js for the
gateways.

Dolt and the Beads server listen only on loopback. Tailscale Serve and Funnel
are the only ingress, so the tailnet policy decides who can reach what. Only the hub holds core tokens.
The native CLI and automation API use separate SHA-256 token registries and
operation lists. The CLI gateway stamps the machine identity and excludes
issue deletion and sweeping. Automation and the optional OAuth MCP endpoint
share the validated [tool table](hub/tools.js).

Releases are immutable directories named by the full `origin/main` SHA. Deploy
prepares and tests a release, then switches a `current` symlink; rollback
switches it back to an already prepared SHA. The database, OAuth state and
secrets live outside the release, so a rollback changes code only.

## develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

`all` runs the secret scan, ESLint, TypeScript, Prettier and the hub tests.

## license

MIT, see [LICENSE](LICENSE). This repository began as a fork of Maximilian
Antoni's [beads-ui](https://github.com/mantoni/beads-ui), whose notice the
license keeps.
