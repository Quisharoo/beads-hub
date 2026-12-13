# beads hub

A private, central, auditable job board for a fleet of AI coding agents, so they coordinate instead of colliding.

## use

The [hub runbook](docs/beads-hub.md) sets up the hub host: binaries, secrets,
release, Tailscale routes, backups and the optional public MCP endpoint.

Use the install command supplied by your hub owner. For example,

```sh
installer=$(curl -qfsS https://hub.example.test/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
```

The installer verifies the Beads download and installs `~/.local/bin/bdh`.
On a new machine it prints a link and a code. Open the link on the owner's
Tailscale device, match the code and tap **Approve** within ten minutes.
The installing machine needs no VPN, SSH key or GitHub login. Run the same
command to upgrade an existing machine without another approval.

Run `bdh self-check` to see the authenticated machine, project, CLI version
and scopes. It checks a live queue read. Write access means permission to
update issues. If the bin directory is outside PATH, run
`~/.local/bin/bdh self-check` directly.

For a private-only installation, give it a name and point it at the hub. Off the
hub, `BEADS_HUB_SSH_TARGET` is the SSH destination that issues the client's
token. `BEADS_HUB_HOST` is the hub's Tailscale DNS name. Both are required off the hub.

```sh
export BEADS_HUB_SSH_TARGET=operator@hub.example.test
export BEADS_HUB_HOST=hub.example.test
./scripts/connect-machine.sh laptop
bdh ready
```

This installs a checksum-verified Beads client and the `bdh` wrapper in
`~/.local/bin`. Use `bdh` wherever you would use `bd`, for example
`bdh update <id> --claim`. `./scripts/disconnect-machine.sh laptop` revokes the
client's token and removes its local copy.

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
