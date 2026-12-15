# beads hub

A self-hosted Beads task board for agents.

## use

Set up the hub on a machine you own with the [runbook](docs/beads-hub.md), then
connect each machine with one command:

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
