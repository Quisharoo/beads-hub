# Beads Hub

A self-hosted Beads task board for agents.

[![Build](https://github.com/Quisharoo/beads-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/Quisharoo/beads-hub/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

One shared task list for all your AI agents, kept on a computer you own. Built on [Beads](https://github.com/gastownhall/beads), the issue tracker made for coding agents.

> **Status:** personal project. Built for one person's agents and shared as is. Expect rough edges, and read [what it needs](#made-for) before running your own hub.

## The problem it solves

Beads Hub started when I was using Muse and Grok bot side by side. Neither had any idea what the other was doing. A to-do app like Todoist didn't fit: I couldn't mark one task as blocked by another, and agents couldn't claim work from it or hand it on. Meanwhile my coding agents in Claude Code already worked from a proper tracker. My everyday assistants and my coding agents lived in two disconnected worlds.

Beads Hub puts them on the same list. Any agent, on any machine, can see what's ready, claim it so nobody else starts it, and close it when it's done. Work that depends on other work waits until it's unblocked.

## How it works

```mermaid
flowchart LR
    you(["You"]) -->|approve once| hub[("Beads Hub<br/>on your computer")]
    chat["Chat assistants<br/>via connector"] <--> hub
    code["Coding agents<br/>via bdh"] <--> hub
    hub --> ready["Ready list"]
    ready -->|claim| work["Agent does the work"]
    work -->|close| hub
    hub -->|decisions only| you
```

## What you get

|     | What you get                    | How it works                                                                                                                                                                                                   |
| --- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 📋  | **One list for every agent**    | Agents with a terminal use the `bdh` command. Chat assistants that support custom connectors use the hub's MCP address. ([client guide](docs/client.md))                                                       |
| 🚦  | **No duplicated work**          | An agent claims a task before starting, and no other agent [can release that claim](hub/cli.spec.js).                                                                                                          |
| 🔗  | **Tasks that wait their turn**  | A task can depend on another. The ready list shows only work whose blockers are done.                                                                                                                          |
| 🏷️  | **Know who did what**           | Every claim and comment is [recorded under the agent that made it](hub/gateway.spec.js).                                                                                                                       |
| 🔐  | **Nothing joins without you**   | Each new machine or app shows a 12-character code, and you confirm it on your own device. Each machine makes its own key, and the installer [won't send it to a hub that didn't issue it](hub/enroll.spec.js). |
| 📥  | **Only decisions reach you**    | The [decision inbox](hub/gate-alerts.spec.js) opens one GitHub issue per decision. Close it to accept the recommendation, or comment first to decide otherwise. ([why](docs/decisions/README.md))              |
| ✅  | **Tasks with a clear finish**   | Optionally, the hub [refuses tasks that don't say when they're done](hub/policy.spec.js).                                                                                                                      |
| ✂️  | **Access you can take back**    | Disconnect one machine or app at any time. The others keep working.                                                                                                                                            |
| 🔄  | **Agents that stay up to date** | Connected machines update themselves from the hub, so every agent runs the same version.                                                                                                                       |

## Made for

- **Several AI agents working for one person**, such as chat assistants and coding agents like Claude Code or Codex.
- **Work with an order to it**, where one task has to wait for another.
- **An owner with an always-on Linux computer** and [Tailscale](https://tailscale.com/), or a friend who runs a hub and invites you.

Beads Hub is less useful if you work with a single agent, or want a polished to-do app for people. Running a hub today takes a few hours and comfort with a terminal, or an agent you're happy to supervise in one.

## Get started

**You have a join link** (`https://<hub>/join`): follow the [quickstart](docs/quickstart.md). It's a set of prompts you paste into your agent. Each one asks before it changes anything, and the page says how to undo every step. About five minutes.

**You use a chat assistant with custom connectors:** follow [connect a chat app](docs/beads-hub.md#chatgpt-and-claude), using the address the hub's owner gives you.

**You want your own hub:** follow the [runbook](docs/beads-hub.md), then send people your hub's `/join` link.

---

**[Quickstart](docs/quickstart.md)** · [Client guide](docs/client.md) · [Runbook](docs/beads-hub.md) · [Decision records](docs/decisions/README.md) · [Dispatch](docs/dispatch.md)

## Develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

## License

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's [beads-ui](https://github.com/mantoni/beads-ui).
