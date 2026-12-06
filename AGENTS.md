# Beads hub agent guide

- Use `bdh` for shared task tracking. Never run plain `bd setup` in a
  hub-connected repository. Run `bdh setup` to install hub-aware agent hooks.

- Use [the hub runbook](docs/beads-hub.md) for service ownership, client setup,
  and operational constraints. Hub gateway code, tests, service units, and
  release scripts live under `hub/`.
- Keep the core Beads and Dolt listeners on loopback. Preserve per-client
  permissions and attribution at the gateways and keep public ingress opt-in.
- Keep credentials and host-specific identifiers in operator-owned
  configuration. Use placeholders in repository examples.
- Use ECMAScript modules and JSDoc types for JavaScript. Test gateway and
  release behavior with Node's test runner.
- Run `npm ci`, `npm ci --prefix hub --ignore-scripts`, and `npm run all` before
  handoff. The aggregate check includes the secret scan and hub tests.
- Leave `CHANGES.md` as historical upstream release notes.
