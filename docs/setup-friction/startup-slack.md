# Setup friction: a four-person startup on Slack

Bead: hub-16mth. Read against branch `inbox-channels` (the channel-contract
inbox), in a cloud container with no hub host, no Tailscale and no real
accounts.

**The team.** Four people. Agents run in GitHub Actions and on laptops. Everyone
lives in Slack. They want one shared activity channel, and each decision routed
to whoever owns the area it is about (infra, billing, product, hiring).

**What I did.** Read the README, quickstart, client guide, runbook, dispatch,
weekly and decision records. Ran `npm run setup && npm run all`. Tried to fetch
the pinned core, client and Dolt with `scripts/contract/fetch.sh` to run a real
gateway. Drove `hub/inbox.js` and `hub/human-gate.js` directly with a fake
Slack-shaped channel to see how routing and ownership behave.

## 1. What worked

- **The checkout is healthy.** `npm run setup && npm run all` passed in this
  container: 166 Node tests and 139 ops tests, secret scan, lint, types and
  formatting. Node 22, Go, jq, flock and systemd were present.
- **The task loop fits a team.** Claim, lease, heartbeat and reclaim, per-actor
  attribution (`<machine>/<agent>/<session>`), dependencies, `bdh ready`
  filtered by `repo:<name>` labels and `policy.json` refusing work without
  acceptance all carry over unchanged to four people.
- **Cloud identities exist.** `scripts/join.sh cloud` issues one key per trusted
  environment, and `bdh setup` writes the session hooks. That is most of what a
  GitHub Actions job needs.
- **The inbox is now a contract.** `DecisionChannel` in `hub/inbox.js` is small
  (`open`, `read`, `reopen`, `retire`) and `hub/inbox-contract.js` gives a
  ready-made test for a new channel. A Slack channel stub satisfied the shape in
  about 20 lines.
- **Area labels are already a convention.** `hub/conventions.md.example` asks
  for one area label per bead, so the data a router needs is usually there.
- **Handoff wake** (`hub/handoff-wake.js`) proves the hub can already POST to an
  outside HTTPS URL on a timer.

## 2. What made it hard, worst first

1. **Decisions go to exactly one person, by design.** `DecisionChannel.owner` is
   a single identity. `syncInbox` posts every new gate on the first channel only
   (`const [route] = channels`); a second channel never receives a post. When I
   closed a gate as a teammate (`U_BOB`) on a channel owned by the founder, the
   core logged `closed by U_BOB, not the owner: reopened`. The gate schema is
   strict, so an agent cannot even say who should decide: a gate with `"area"`
   or `"owner"` is refused (`Unrecognized keys: "area", "owner"`). Decision 0002
   is titled "Decisions reach the owner only through the inbox", and changing it
   needs the owner's say-so, so routing by area is not a configuration change.
   It is a new decision. This blocked our main goal.
2. **No Slack anywhere.** No channel, no notifier, no activity feed, no config
   slot for a webhook or bot token. The only built-in channel is GitHub issues
   through a GitHub App. The `inbox-channels` branch makes a Slack channel
   possible to write, but nothing in the repo or docs describes one, and
   `hub/gate-alerts.js` hard-wires `githubChannel`, so adding one is a code
   change to the hub, not a setting.
3. **One approver for every machine.** Enrolment approval (`/admin` on
   port 10000) checks a single owner Tailscale login from `enroll.json`. Four
   people each adding laptops and CI environments all queue on one person's
   phone. The README says so ("Several AI agents working for one person"), but
   the quickstart reads as if anyone could approve.
4. **The host is assumed, and it is specific.** The runbook needs an always-on
   Linux host with a systemd user manager, Tailscale with Serve and Funnel,
   `sudo -n tailscale serve`, Go 1.26.5+ with toolchain downloads, and a GitHub
   checkout at `~/code/beads-hub` that the hub signs and deploys from itself. We
   have no such box; we would rent a VPS just for this. "A few hours" in the
   README is optimistic for someone new to Tailscale Funnel and commit-signature
   gated auto-deploy.
5. **Could not run a hub here.** `scripts/contract/fetch.sh` failed with a proxy
   403 at `codeload.github.com` (source archive for the core build in
   `hub/prepare-core.sh`). The client guide's allowlist names only `github.com`
   and `release-assets.githubusercontent.com`; hub preparation and the contract
   test also need `codeload.github.com` (and the Go proxy). I stopped there
   rather than widen the network.
6. **GitHub Actions is not a documented platform.** "Cloud containers" in
   `docs/client.md` describes a Claude Code cloud session: a SessionStart hook
   that installs `bdh` in the background. An Actions runner has no session hook,
   is not on the tailnet, and is ephemeral. I had to guess: install `bdh` from
   the public installer listener in a workflow step using a `BEADS_CLOUD_TOKEN`
   repository secret, or join the runner to the tailnet with a Tailscale auth
   key. Neither is written down, and auto-deploy's consumer-hook PRs
   (`cloud-hook-repos`) only cover Claude hooks.
7. **The docs describe one owner's estate.** Dispatch is macOS launchd only
   (`docs/dispatch.md`, `ops/*.plist.template`). Recovery and archives mention
   hel, "the Pro", a NAS, a vps-health CSV, Better Stack heartbeats, TestFlight
   and Xcode Cloud. Decision 0002 names the owner's private inbox repo and says
   the app key "lives only on hel". It took a while to tell which parts are the
   product and which are one person's setup.
8. **Credentials are many and scattered.** To reach a first decision I counted
   at least: a VPS, a Tailscale account with Funnel and HTTPS certificates, a
   GitHub App (ID, private key, issues read/write on a private repo), a gateway
   token and `core-tokens` line, an OAuth signing key, a deploy signing trust
   root (web-flow GPG or allowed signers), one `BEADS_CLOUD_TOKEN` per Actions
   environment, and Slack credentials the hub has nowhere to put. There is no
   single checklist; they are spread across six runbook sections.

### Credentials and decisions I would have needed

| Need                                                 | Why                                               |
| ---------------------------------------------------- | ------------------------------------------------- |
| An always-on Linux VPS with systemd user services    | The hub host. Nothing else is supported.          |
| Tailscale tailnet with Funnel and HTTPS certs        | Private 10000/10443 routes, public 443 installer. |
| One owner Tailscale login (`enroll.json`)            | The only person who can approve machines.         |
| GitHub App + private inbox repo, App ID and `.pem`   | The only decision channel today.                  |
| Gateway token, `core-tokens`, `oauth-signing-key`    | Core and OAuth, generated on the host.            |
| `BEADS_DEPLOY_GNUPGHOME` or allowed signers          | Auto-deploy refuses unsigned main commits.        |
| `BEADS_CLOUD_TOKEN` per repo or Actions environment  | Agents in GitHub Actions, one identity each.      |
| Slack bot token (`chat:write`) or incoming webhook   | Activity channel and decisions. No slot exists.   |
| A Tailscale auth key for runners, or public listener | Actions runners are not on the tailnet.           |
| Who owns each area (infra, billing, product, hiring) | Routing. The hub has no place to record it.       |
| Owner sign-off to amend decision 0002                | Routing to several people contradicts it.         |

I carried on as if each existed. With them, I would have a working hub whose
decisions all go to one founder's GitHub notifications, and no Slack.

## 3. What our platform needs that the hub has no answer for

- **A shared activity channel.** Nothing emits "claimed", "closed", "PR merged",
  "gate opened" anywhere a team reads. Decision 0003 rejects dashboards and
  status pages, and `events:watch` is off because the journal is off. Handoff
  wake posts `{"label","ids"}`, which Slack incoming webhooks reject (they need
  `text`), and only for unclaimed handoffs.
- **Area owners.** A map from area label (or project label) to a person, and a
  gate that inherits the area of the bead it blocks. Today the inbox ignores the
  blocked bead's labels and the gate schema forbids extra keys.
- **Several people who may answer.** `same(reading.by, channel.owner)` is the
  whole authorisation model. We need "the area owner, or any founder as
  fallback", and a log of who answered.
- **A Slack decision channel.** Post with buttons for each option, read the
  picked option and thread replies, map Slack user IDs to people. The contract
  already supports `choice` and `replies`; the channel, its config and its
  credential storage do not exist.
- **Several approvers.** Any of the four should be able to approve their own
  machines and CI environments.
- **GitHub Actions as a first-class client.** A documented workflow step (or
  reusable action) that installs `bdh`, uses a repository secret and reaches the
  hub without joining the tailnet, plus how claims behave when the runner dies
  (the lease will reclaim, but the docs only describe agent sessions).
- **Linux or hosted dispatch.** ops-dispatch is macOS launchd only. A startup
  without an always-on Mac has no unattended worker.

## 4. Verdict

Not as it stands. The task core is good and would serve four people: claims,
attribution, dependencies, acceptance policy and per-environment keys all work
for a team, and the checkout's own checks pass cleanly. But the two things we
came for, a Slack activity channel and decisions routed to the person who owns
the area, run against the hub's founding decisions: one owner, one inbox, no
dashboards. The new channel contract makes Slack technically reachable, yet
every decision would still land on one founder and a teammate's answer would be
undone. Add the cost of a dedicated Tailscale-fronted Linux host, a macOS-only
dispatcher and a single approver, and we would be adopting someone's personal
system and forking it on day one. I would revisit if the hub gains area owners,
more than one answerer and a Slack channel that passes `inbox-contract.js`;
until then a team our size is better served by a tracker with Slack built in,
with Beads used per repository.
