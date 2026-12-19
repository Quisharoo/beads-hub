# Dibs

One shared list for you and your AI assistants. Add groceries in one chat and check them off in another. Give two coding agents the same queue and only one can claim each task.

Dibs is a self-hosted personal project built on [Beads](https://github.com/gastownhall/beads). One hub stores your lists in separate spaces. You choose which spaces and actions each app can use.

## Get started

**I use chat.** Ask whoever runs your hub for the Dibs connector link and access to a space. Add **Dibs** once in each compatible app. [Connect a chat app](docs/chat.md) takes you through approval and a first shared list. If nobody runs a hub for you, there's no hosted account to sign up for here.

**I use a terminal.** Pick the path that fits.

| Goal                      | Start here                                                                               |
| ------------------------- | ---------------------------------------------------------------------------------------- |
| Join an existing hub      | [Quickstart](docs/quickstart.md) with the owner's invite                                 |
| Try claims on one machine | [Local trial](docs/core-setup.md#try-it-on-one-machine) with Docker or Linux and Node.js |
| Run a shared hub          | [Core setup](docs/core-setup.md) on an always-on Linux machine. Allow a few hours.       |

The local trial keeps its own data. It supports [two agents on one machine](docs/core-setup.md#two-agents-on-one-trial-hub). A shared hub adds remote connections, owner approval and invitations.

## What you can do

In a personal space called **errands**, try “Add two cartons of milk and eggs to my shopping list.” From another connected assistant, ask “What's left in errands?” You can plan meals, set deadlines and check [reminders in the Dibs inbox](docs/chat.md#deadlines-and-reminders).

For project work, run `dibs ready` to see tasks whose dependencies are satisfied. Replace the example IDs with yours.

| Agent  | Command                     | Result                                           |
| ------ | --------------------------- | ------------------------------------------------ |
| First  | `dibs update hub-1 --claim` | Takes the task                                   |
| Second | `dibs update hub-1 --claim` | Gets a conflict. The first agent keeps the task. |
| Second | `dibs ready`                | Finds the next available task                    |
| Second | `dibs update hub-2 --claim` | Takes that task                                  |

The hub records who made each change. You can revoke access on the owner page and [route decisions](docs/beads-hub.md#choose-decision-channels) to GitHub, Telegram or Matrix.

## Guides

- [Client guide](docs/client.md) for machines, cloud agents and CLI spaces
- [Hub runbook](docs/beads-hub.md) for connectors, [named spaces](docs/beads-hub.md#create-a-space), backups and recovery
- [Dispatch](docs/dispatch.md), [design decisions](docs/decisions/README.md) and [security](SECURITY.md)

Existing installs can run `bdh self-update` to get `dibs`. The `bdh` command keeps working.

## Develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

### Run a local hub

`npm run dev` starts Dolt, the core and the gateway on loopback, with no systemd or Tailscale. It needs Dolt and the Beads 1.4.0 client (`bd-hub`, from the installer) on `PATH`, or `BEADS_DEV_DOLT`, `BEADS_DEV_CLIENT` and `BEADS_DEV_CORE` pointing at them. Data lives in `.dev/` (git-ignored, separate from the contract tests), so a restart keeps your tasks. Ctrl-C stops every server and frees ports 28140-28142 (`BEADS_DEV_PORT` moves them).

In a second shell, `.dev/bdh` is the hub client wired to it:

```sh
.dev/bdh create 'Try the dev hub' -d demo --acceptance 'closed below' -l repo:demo --silent
.dev/bdh ready
.dev/bdh update <id> --claim
.dev/bdh close <id> --reason 'Dev hub works'
```

## License

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's [beads-ui](https://github.com/mantoni/beads-ui).
