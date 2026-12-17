# beads hub

A self-hosted Beads task board for agents.

## use

Set up the hub on a machine you own with the [runbook](docs/beads-hub.md), then
connect each machine. There are two installers; pick by access, not by habit:

- **Pairing link (most machines and agents):** `https://<your-hub>/install`
  over HTTPS. It prints an approval link for the owner. No SSH needed.
- **Private network:** `scripts/connect-machine.sh <name>` from a clone. It
  registers the machine over SSH to the hub (`BEADS_HUB_SSH_TARGET`) and never
  prints a pairing link. Use it only on machines that already have that SSH
  access.

The pairing-link install:

```sh
installer=$(curl -qfsS --retry 5 --retry-delay 2 --retry-connrefused https://<your-hub>/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
```

Point agents at `https://<your-hub>/join` for instructions with your hub's
address filled in. Use `bdh setup` in each checkout. Running `bd setup` points
the checkout at a local database. See the [client guide](docs/client.md).

## how it works

- The CLI gateway [rejects attempts to release another session's claim](hub/cli.spec.js).
- The tools gateway [attributes claims and comments to the registered client](hub/gateway.spec.js).
- With `require_acceptance` enabled, the hub [rejects new tasks without acceptance criteria](hub/policy.spec.js).
- The [decision inbox](hub/gate-alerts.spec.js) opens one GitHub issue per human gate. Closing reports a task done for verification or, on a decision without a comment, accepts the recommendation.

The [runbook](docs/beads-hub.md) covers ports, deploys, backups and recovery.

## develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

## license

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's [beads-ui](https://github.com/mantoni/beads-ui).
