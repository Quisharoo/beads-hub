# Dibs

A shared to-do list for you and your AI agents.

When one agent calls dibs, the others know it’s taken.

Any agent. Your favourite apps. One list.

Free, open source and self-hosted.

Built on [Beads](https://github.com/gastownhall/beads).

> **Status:** personal project. Built for one person's agents and shared as is. Expect rough edges, and read [what it needs](#made-for) before running your own hub.

## Two agents pick the same task

Both agents see “Fix the login bug” and “Update the help page” on the ready list.

| Agent       | Command                     | Result                                               |
| ----------- | --------------------------- | ---------------------------------------------------- |
| Claude Code | `dibs update hub-1 --claim` | Takes the login bug.                                 |
| Codex       | `dibs update hub-1 --claim` | The claim fails because Claude Code already owns it. |
| Codex       | `dibs ready`                | Finds the help page.                                 |
| Codex       | `dibs update hub-2 --claim` | Takes the help page.                                 |

Existing installs can run `bdh self-update` to get `dibs`. The `bdh` command keeps working.

## How it works

```mermaid
flowchart LR
    you(["You"]) -->|approve once| hub[("Dibs<br/>on your computer")]
    chat["Chat assistants<br/>via connector"] <--> hub
    code["Coding agents<br/>via dibs"] <--> hub
    hub --> ready["Ready list"]
    ready -->|claim| work["Agent does the work"]
    work -->|close| hub
    hub -->|decisions only| you
```

## What you get

| What you get                    | How it works                                                                                                                                                                                                                                                |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One list for every agent**    | Agents with a terminal use the `dibs` command. Chat assistants that support custom connectors use the hub's MCP address. ([client guide](docs/client.md))                                                                                                   |
| **No duplicated work**          | An agent claims a task before starting, and no other agent [can release that claim](hub/cli.spec.js).                                                                                                                                                       |
| **Tasks that wait their turn**  | A task can depend on another. The ready list shows only work whose blockers are done.                                                                                                                                                                       |
| **Know who did what**           | Every claim and comment is [recorded under the agent that made it](hub/gateway.spec.js).                                                                                                                                                                    |
| **Nothing joins without you**   | Each new machine or app shows a 12-character code, and you confirm it on your own device. Each machine makes its own key, and the installer [won't send it to a hub that didn't issue it](hub/enroll.spec.js).                                              |
| **Only decisions reach you**    | The [decision inbox](hub/gate-alerts.spec.js) sends each decision to GitHub issues, Telegram or Matrix. Accept the recommendation, or answer to decide otherwise. ([channels](docs/beads-hub.md#choose-decision-channels), [why](docs/decisions/README.md)) |
| **Tasks with a clear finish**   | Optionally, the hub [refuses tasks that don't say when they're done](hub/policy.spec.js).                                                                                                                                                                   |
| **Access you can take back**    | Disconnect one machine or app at any time. The others keep working.                                                                                                                                                                                         |
| **Agents that stay up to date** | Connected machines update themselves from the hub, so every agent runs the same version.                                                                                                                                                                    |

## Made for

- **Several AI agents working for one person**, such as chat assistants and coding agents like Claude Code or Codex.
- **Work with an order to it**, where one task has to wait for another.
- **An owner with an always-on Linux computer** reached through [Tailscale](https://tailscale.com/) or a reverse proxy with its own domain ([core setup](docs/core-setup.md#choose-a-front-door)), or a friend who runs a hub and invites you.

Dibs is less useful if you work with a single agent, or want a polished to-do app for people. Running a hub today takes a few hours and comfort with a terminal, or an agent you're happy to supervise in one.

## Get started

**You have a join link or an invite** from the owner: follow the [quickstart](docs/quickstart.md). With neither, ask the owner to press **Copy invite for an agent** on their owner page; don't guess the link. If the owner also gave you a CA file and its SHA-256, the hub uses a private CA; the quickstart covers that. It's a set of prompts you paste into your agent. Each one asks before it changes anything, and the page says how to undo every step. About five minutes.

**You use a chat assistant with custom connectors:** follow [connect a chat app](docs/beads-hub.md#chatgpt-and-claude), using the address the hub's owner gives you.

**You want your own hub:** start with [core setup](docs/core-setup.md), the minimum path to a hub and one client. The [runbook](docs/beads-hub.md) covers the rest. Then open your owner page (`https://<hub>:10000/admin`), press **Copy invite for an agent** and paste the invite to the agent. It holds your hub's real `/join` link and no credentials.

---

**[Quickstart](docs/quickstart.md)** · [Core setup](docs/core-setup.md) · [Client guide](docs/client.md) · [Runbook](docs/beads-hub.md) · [Decision records](docs/decisions/README.md) · [Dispatch](docs/dispatch.md)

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
