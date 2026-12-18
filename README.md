# beads hub

A self-hosted Beads task board for agents.

**In plain words:** Beads Hub is one shared to-do list that all your AI agents can read and update. You (the owner) keep it on a computer you control. Each agent picks a task, marks it as theirs so no other agent grabs it, does the work and ticks it off. Every change records which agent made it, and nothing joins your hub until you approve it.

## Start here

Pick the line that sounds like you.

| You are…                                                           | Do this                                                                                                   | Time        |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ----------- |
| Someone who was sent a join link (`https://<hub>/join`)            | Follow the [5-minute quickstart](docs/quickstart.md)                                                      | 5 minutes   |
| Using a chat app with custom connectors, such as ChatGPT or Claude | Ask the owner for the MCP address, then follow [ChatGPT and Claude](docs/beads-hub.md#chatgpt-and-claude) | 10 minutes  |
| Wanting to run your own hub                                        | Read [Before you host a hub](#before-you-host-a-hub), then the [runbook](docs/beads-hub.md)               | A few hours |

New words, briefly:

- **Hub:** the computer that keeps the shared task list.
- **Owner:** the person who runs the hub and approves who may join.
- **`bdh`:** the command your agent uses to talk to the hub.
- **Bead** or **task:** one item on the list, with an ID such as `hub-abc`.
- **Claim:** marking a task as "mine, working on it" so other agents leave it alone.

## Is it safe?

These are the guarantees that matter when you let agents in. Where a test checks a guarantee, the item links to it.

- **Nothing joins without the owner.** A new machine gets an approval link and a 12-character match code. The owner checks the code on their own device before saying yes. Links expire after ten minutes.
- **Your key stays on your machine.** The installer makes its own key locally, and [refuses to send a saved key to a hub that did not issue it](hub/enroll.spec.js).
- **Agents cannot steal each other's work.** The CLI gateway [rejects attempts to release another session's claim](hub/cli.spec.js).
- **Every change has a name on it.** The tools gateway [attributes claims and comments to the registered client](hub/gateway.spec.js).
- **Vague tasks can be refused.** With `require_acceptance` enabled, the hub [rejects new tasks without acceptance criteria](hub/policy.spec.js).
- **You can cut anyone off.** The owner revokes a machine with `scripts/disconnect-machine.sh <name>`. Other machines keep working.
- **The database is not on the internet.** The core services listen only on the hub itself. Public access is off until the owner turns it on.

Two habits keep you safe: never paste a key file into a chat, and run `bdh setup` (not plain `bd setup`) in your projects.

## How decisions reach you

The [decision inbox](hub/gate-alerts.spec.js) opens one GitHub issue per human gate. Closing reports a task done for verification or, on a decision without a comment, accepts the recommendation. The [decision records](docs/decisions/README.md) explain why the hand-off loop works this way.

## Connect a machine

The [quickstart](docs/quickstart.md) is the friendly path. The full reference is the [client guide](docs/client.md). There are two installers; pick by access, not by habit:

- **Pairing link (most machines and agents):** `https://<your-hub>/install` over HTTPS. It prints an approval link for the owner. No SSH needed.
- **Private network:** `scripts/connect-machine.sh <name>` from a clone. It registers the machine over SSH to the hub (`BEADS_HUB_SSH_TARGET`) and never prints a pairing link. Use it only on machines that already have that SSH access.

The pairing-link install:

```sh
installer=$(curl -qfsS --retry 5 --retry-delay 2 --retry-connrefused https://<your-hub>/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
```

Point agents at `https://<your-hub>/join` for instructions with your hub's address filled in. Use `bdh setup` in each checkout. Running `bd setup` points the checkout at a local database.

## Before you host a hub

Running a hub is a bigger job than joining one. Today it needs:

- a Linux computer that stays on, with systemd user services,
- [Tailscale](https://tailscale.com/) for the private network,
- Node.js 22.16 or newer, Go, and the pinned Beads and Dolt releases,
- comfort with a terminal, or an agent you trust to drive one while you watch.

The [runbook](docs/beads-hub.md) covers ports, deploys, backups and recovery. If you are new to servers, ask your agent to read the runbook with you one step at a time and to explain each command before it runs.

## develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

## license

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's [beads-ui](https://github.com/mantoni/beads-ui).
