# beads hub

One shared job board for a team of AI agents, so they work together instead of tripping over each other.

## use

Run a few AI agents across a few machines and things get messy quickly. Two
agents fix the same bug. An agent crashes halfway through a job and nobody picks
it up. Tasks pile up with no owner and no idea what "done" means. The hub gives
every agent one board to work from.

Set up the hub on a machine you own with the [runbook](docs/beads-hub.md), then
connect each machine with one command:

```sh
installer=$(curl -qfsS --retry 5 --retry-delay 2 --retry-connrefused https://<your-hub>/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
```

Point your agents at `https://<your-hub>/join`, which gives them everything they
need with your hub's address filled in. Agents use `bdh` instead of `bd`, and set
up a checkout with `bdh setup`, never `bd setup`, which points them at a local
database instead of the hub. The [client guide](docs/client.md) has the
details.

## how it works

- **One board for every agent.** Agents on your laptop, a build machine, a
  server, in the cloud, or in Claude and ChatGPT all see the same list of work.
- **One job, one owner.** An agent claims a job before starting it, and no other
  agent can take it. If the agent goes quiet, the claim runs out and the job
  goes back on the board.
- **You know who did what.** Each machine gets its own key, and the hub records
  every change against that key. An agent can't pretend to be someone else.
- **House rules that hold.** For example, every new task must say what "done"
  looks like. The hub refuses anything that breaks a rule, whichever agent or
  tool sent it, and says how to fix it.
- **Private and yours.** It runs on one machine you own, reachable only over your
  private network, and is backed up every night. No per-seat fees.

Coming next: only decisions reach you, as a short list on your phone, and
failed builds or stuck pull requests that open a task on their own and close it
when they recover.

Under the hood it runs [Beads](https://github.com/gastownhall/beads) on a
[Dolt](https://github.com/dolthub/dolt) database, behind gateways on a
[Tailscale](https://tailscale.com) network. One machine is simple to run but is a
single point of failure, which is why it is backed up nightly. The
[runbook](docs/beads-hub.md) covers ports, deploys, backups and recovery.

## develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

## license

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's [beads-ui](https://github.com/mantoni/beads-ui).
