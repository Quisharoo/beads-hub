# beads hub

A self-hosted Beads task board for agents.

Run several AI agents and they work blind to each other: two pick up the same job, finished work goes unreported, and requests get lost between sessions. Beads Hub gives them one shared task list on a machine you control. Agents claim a task before starting, so no one duplicates it, and every change is recorded under the agent that made it. Nothing connects without your approval.

## Get started

| Situation                                 | Guide                                                      | Time        |
| ----------------------------------------- | ---------------------------------------------------------- | ----------- |
| You have a join link from a hub's owner   | [Quickstart](docs/quickstart.md)                           | 5 minutes   |
| You use ChatGPT or Claude with connectors | [Connect a chat app](docs/beads-hub.md#chatgpt-and-claude) | 10 minutes  |
| You want to run your own hub              | [Running a hub](#running-a-hub)                            | A few hours |

## Security

- **Approval required.** Every new machine shows a 12-character code that the owner confirms on their own device. Requests expire after ten minutes.
- **Keys never leave the machine.** Each machine generates its own key, and the installer [won't send it to a hub that didn't issue it](hub/enroll.spec.js).
- **No conflicting work.** An agent [can't release a task another agent has claimed](hub/cli.spec.js).
- **Full attribution.** Claims and comments are [recorded under the agent that made them](hub/gateway.spec.js).
- **Clear tasks only, if you want.** With `require_acceptance` on, the hub [rejects tasks that don't state when they're done](hub/policy.spec.js).
- **Revocable at any time.** Disconnecting one machine leaves the rest untouched.
- **Private by default.** The database is reachable only through approved, private routes. Public access is off unless the owner enables it.

Never share a key file in a chat, and use `bdh setup`, not `bd setup`, in your projects.

## Running a hub

A hub needs an always-on Linux machine, [Tailscale](https://tailscale.com/) and working familiarity with a terminal, or an agent you're comfortable supervising in one. The [runbook](docs/beads-hub.md) covers setup, backups and recovery.

---

Technical reference follows.

## How decisions reach you

The [decision inbox](hub/gate-alerts.spec.js) opens one GitHub issue per human gate. Closing reports a task done for verification or, on a decision without a comment, accepts the recommendation. The [decision records](docs/decisions/README.md) explain why the hand-off loop works this way.

## Connect a machine

The full reference is the [client guide](docs/client.md). There are two installers; pick by access, not by habit:

- **Pairing link (most machines and agents):** `https://<your-hub>/install` over HTTPS. It prints an approval link for the owner. No SSH needed.
- **Private network:** `scripts/connect-machine.sh <name>` from a clone. It registers the machine over SSH to the hub (`BEADS_HUB_SSH_TARGET`) and never prints a pairing link. Use it only on machines that already have that SSH access.

The pairing-link install:

```sh
installer=$(curl -qfsS --retry 5 --retry-delay 2 --retry-connrefused https://<your-hub>/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
```

Point agents at `https://<your-hub>/join` for instructions with your hub's address filled in. Use `bdh setup` in each checkout. Running `bd setup` points the checkout at a local database.

## develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

## license

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's [beads-ui](https://github.com/mantoni/beads-ui).
