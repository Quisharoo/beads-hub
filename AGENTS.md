# Beads hub agent guide

- Use `bdh` for shared task tracking. Never run plain `bd setup` in a
  hub-connected repository. Run `bdh setup` to install hub-aware agent hooks.

- To connect a machine, follow [the client guide](docs/client.md). Use
  [the hub runbook](docs/beads-hub.md) for service ownership and operational
  constraints. Hub gateway code, tests, service units, and release scripts live
  under `hub/`.
- Keep the core Beads and Dolt listeners on loopback. Preserve per-client
  permissions and attribution at the gateways and keep public ingress opt-in.
- Keep credentials, addresses and the owner's identifiers in operator-owned
  configuration. Use placeholders in repository examples. The shared standard
  (`standard / check`) enforces this on files, history and every PR's title,
  body and commits; `scripts/scan-secrets.js` adds the hub-only rules. Machine
  nicknames such as hel are fine in prose.
- Use ECMAScript modules and JSDoc types for JavaScript. Test gateway and
  release behavior with Node's test runner.
- Work in a worktree from `origin/main` (`git worktree add <path> origin/main`),
  not in a shared checkout: nothing keeps one current, and agents have read code
  a hundred lines out of date. A SessionStart hook says when `main` here is
  behind.
- Run `npm run setup` and `npm run all` before handoff. The aggregate check
  includes the secret scan and hub tests.

<!-- prettier-ignore-start -->
Delegation principles: [the delegation manifesto](https://github.com/Quisharoo/delegation-manifesto).
Enforce them with the strongest mechanism that fits (types, generated copies, behaviour tests), never a regex over source.
When a breach slips through, the fix adds the check that would have caught it, and that check's failure names the principle and the fix.
<!-- prettier-ignore-end -->

## Review guidelines

- Report only P0/P1 findings: bead data lost or corrupted, a credential or
  secret exposed, hub auth bypassed, a gate (required check, Codex review, draft
  hold) that can be skipped so unreviewed code merges or deploys, or a change
  that breaks connected clients (`bdh`, agents, ops timers) in use. Skip P2/P3,
  style, docs and test polish: any open Codex thread blocks the merge, so a
  minor finding costs a fix round (decision 0001).
- A new second owner of an existing decision is a blocking finding.
