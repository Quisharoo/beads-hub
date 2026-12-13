# beads hub

A private, central, auditable job board for a fleet of AI coding agents, so they
coordinate instead of colliding.

## the problem

Autonomous coding agents run on several machines and in the cloud. Without one
shared list of work:

- each agent sees only its own local copy of the work
- two agents pick up the same job
- nobody can tell what is claimed, stuck or finished
- the record of who changed what can't be trusted

So the list has to live in one place that every agent can reach. That place
must not be open to the internet by default, and no client should be able to
claim to be someone else.

## the shape

- **One central host holds the state.** A versioned database records the
  history of every change, and a task API runs on top of it.
- **It is reachable only over a private network.** Every service listens on
  localhost, and a private mesh VPN is the only way in, so network membership
  decides who can connect.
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

## built with

[Beads](https://github.com/gastownhall/beads) for the task queue,
[Dolt](https://github.com/dolthub/dolt) for the versioned database,
[Tailscale](https://tailscale.com) for the private network, and Node.js for the
gateways.

## use

The [hub runbook](docs/beads-hub.md) sets up the hub host: binaries, secrets,
release, Tailscale routes, backups and the optional public MCP endpoint.

To connect a client machine, give it a name and point it at the hub. Off the
hub, `BEADS_HUB_SSH_TARGET` is the SSH destination that issues the client's
token. `BEADS_HUB_HOST` is the hub's Tailscale DNS name; the script asks for it
if unset.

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

Dolt and the Beads server listen only on loopback. Tailscale Serve and Funnel
are the only ingress, so the tailnet policy decides who can reach what. Core
tokens can do anything, including delete, so only trusted CLI clients get one.
Everything else goes through a gateway: the automation API stores only the
SHA-256 of each client token with its allowed tools, and the optional OAuth MCP
endpoint lets one GitHub account in. Both use the same tool table in
[hub/tools.js](hub/tools.js), which validates input and stamps the authenticated
actor on every write, so attribution can't be asserted by the caller.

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
