# beads hub

A private, central, auditable job board for a fleet of AI coding agents, so they coordinate instead of colliding.

## use

Set up the host with the [hub runbook](docs/beads-hub.md). Then run this on each machine with your hub's DNS name:

```sh
installer=$(curl -qfsS https://hub.example.test/install) && bash -c "$installer" && export PATH="$HOME/.local/bin:$PATH"
```

Then send agents `https://<your-hub>/join`, which serves the client guide with your hub's name filled in, and put your labels and priorities in `conventions.md` (see the runbook). The owner approves the private link within ten minutes. Agents should follow the [client guide](docs/client.md) instead, which does not wait for approval. Use `bdh` in place of `bd`, and set up a checkout with `bdh setup`, never `bd setup`, which points agents at a local database.

## how it works

One host holds a versioned [Beads](https://github.com/gastownhall/beads) and [Dolt](https://github.com/dolthub/dolt) database that listens only on loopback, reached through gateways over [Tailscale](https://tailscale.com). Each client has its own key with limited operations, and the server records who changed what from that key, not from what the caller says. One host is simple to run but is a single point of failure, so it is backed up nightly.

## develop

Node.js 22.16 or newer.

```sh
npm run setup && npm run all
```

## license

MIT, see [LICENSE](LICENSE). Forked from Maximilian Antoni's [beads-ui](https://github.com/mantoni/beads-ui).
