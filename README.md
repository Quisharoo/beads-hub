# beads hub

One shared job board for a team of AI agents, so they work together instead of
tripping over each other.

## The problem

Run a few AI coding agents across a few machines and things get messy quickly.
Two agents fix the same bug. An agent crashes halfway through a job, and nobody
picks it up again. Tasks pile up with no clear owner and no idea what "done"
means. And every morning you have to ask around to find out what happened
overnight.

## What the hub does

- **One board for every agent.** Agents on your laptop, your build machine, a
  server, in the cloud, or in Claude and ChatGPT all see the same list of work.
- **One job, one owner.** An agent claims a job before starting it, and no
  other agent can take it. If the agent goes quiet, the claim runs out and the
  job goes back on the board.
- **You know who did what.** Each machine gets its own key, and the hub records
  every change against that key. An agent can't pretend to be someone else.
- **House rules that hold.** For example: every new task must say what "done"
  looks like. The hub refuses anything that breaks a rule, whichever agent or
  tool sent it, and explains how to fix it.
- **Private and yours.** It runs on one machine you own, reachable only over
  your private network, and is backed up every night. No per-seat fees.

## Getting started

1. **Set up the hub** on a machine you own: follow the [runbook](docs/beads-hub.md).
2. **Connect each machine** with one command:

   ```sh
   installer=$(curl -qfsS https://<your-hub>/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
   ```

3. **Point your agents at `https://<your-hub>/join`.** It gives them everything
   they need, with your hub's address filled in.

Write your labels, priorities and house rules in the hub's settings, described in
the [runbook](docs/beads-hub.md).

## For agents

Read the [client guide](docs/client.md), or `https://<your-hub>/join`. In short:
use `bdh` instead of `bd`, and set up a checkout with `bdh setup`, never
`bd setup`, which points agents at a local database instead of the hub.

## What's next

- **Only decisions reach you.** When an agent needs a decision, an approval or
  money from you, it asks. You get a short list on your phone instead of a
  board to read.
- **Problems that report themselves and clear themselves.** Failed builds,
  stuck pull requests and crashes open a task on their own, and close it again
  when they recover.

## Under the hood

The hub runs [Beads](https://github.com/gastownhall/beads) on a
[Dolt](https://github.com/dolthub/dolt) database, behind gateways on a
[Tailscale](https://tailscale.com) network. The [runbook](docs/beads-hub.md)
covers ports, deploys, backups and recovery. One machine is simple to run but is
a single point of failure, which is why it is backed up nightly.

## Develop

Needs Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

## License

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's
[beads-ui](https://github.com/mantoni/beads-ui).
