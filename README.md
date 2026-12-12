# Beads hub

This project runs a shared Beads queue backed by Dolt. Trusted CLI clients
connect over Tailscale. The hub also provides a scoped automation API and an
optional OAuth MCP endpoint. It includes deployment, rollback, backup, and queue
status tooling.

See the [hub runbook](docs/beads-hub.md) for architecture, client setup, and
operations.

## Connect a machine

On each machine, set `BEADS_HUB_SSH_TARGET` to the operator's SSH destination
(such as `operator@hub.example.test`) and run
`./scripts/connect-machine.sh <client-name>`. Set `BEADS_HUB_HOST` to the hub
DNS name or enter it when prompted. On the hub itself, the scripts can use the
local client registry. Use `bdh` from `~/.local/bin` after setup. Run
`./scripts/disconnect-machine.sh <client-name>` from the client to revoke its
credential and remove its local copy.

## Set up agent hooks in a hub repository

**Never run plain `bd setup` in a hub-connected repository.** Upstream setup
installs hooks and instructions that can route agents to the checkout's local
`.beads` database.

Run the current `connect-machine.sh` with your existing client name to install
or update `bdh`. Then run `bdh setup` anywhere inside the Git checkout you want
to configure. Node.js must be on the agent's PATH. Review the project files
before committing them and restart Claude Code or Codex. In Codex, use `/hooks`
to review and trust the project hooks. If hooks were explicitly disabled, enable
the `hooks` feature in your Codex configuration.

The setup adds hub guidance to `AGENTS.md`, installs Claude Code's
`SessionStart` hook (including after compaction), and sets up Codex's startup
and compaction refresh. Running it again keeps one copy of each hook. It
replaces recognized upstream project hooks and managed instructions while
preserving other entries. If you previously enabled a Beads plugin, global hook,
or generated standalone Beads skill, review that integration separately for
plain `bd` commands. The setup leaves the checkout's `.beads` directory and Git
hooks alone.

### Agent task hooks

`connect-machine.sh` also installs two helpers in `~/.local/bin`:

- `beads-task-hook start` claims the task named by `BEADS_TASK` when a Claude
  Code or Codex session starts. Register it as a `SessionStart` hook. It does
  nothing when `BEADS_TASK` is unset, runs in the background for at most 10
  seconds, and always exits 0. Example: `BEADS_TASK=hub-abc codex "<prompt>"`.
- `beads-close-merged` closes open tasks whose metadata `pr` (comma-separated
  pull request numbers, with a `repo` or the operator’s `BEADS_DEFAULT_PR_REPO`)
  have all merged. Link a task with `bdh update <id> --set-metadata pr=123`. Run
  it on one always-on machine, for example from a launchd agent every 10
  minutes. `--dry-run` reports without closing.

## Development

Use Node.js 22.16 or newer. CI tests on Node 22 and 24.

```sh
npm run setup
npm run all
```

Setup installs the locked dependencies for the root, hub and board. CI uses the
same command. To reproduce just the board fallback checks with a local stand-in
for the backend, run `node --test hub/board/unsupported-http.spec.js`.

## Viewers

[btui](https://github.com/AndreasDellrud/beads-tui) is a terminal viewer that
can open sessions in Herdr.
[Upstream beads-ui](https://github.com/mantoni/beads-ui) and
[b9s](https://github.com/vanderheijden86/b9s) are browser viewers. Check each
viewer's backend requirements against your Beads connection before using it with
the shared queue.

## Attribution

This repository originated as a fork of Maximilian Antoni's
[beads-ui](https://github.com/mantoni/beads-ui). Its MIT notice remains in
[LICENSE](LICENSE).
