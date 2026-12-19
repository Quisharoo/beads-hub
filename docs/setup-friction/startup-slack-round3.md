# Setup friction, round 3: startup on Slack and GitHub

Persona: a six-person startup on Slack and GitHub. Several engineers and their
agents share one hub on a VPS behind Caddy with a real domain. They want claims
and closes in a shared Slack channel, and decisions to reach the founder.

Tester: a blind run from a fresh checkout of `main`, using only `README.md` and
`docs/`. The container is disposable, with no systemd user manager and no
outbound access to `codeload.github.com`. No real account, token or machine was
used. Stand-ins: `hub.example.test` in `/etc/hosts`; Caddy's internal CA instead
of ACME; the three services started by hand in place of their units, with the
stock `bd serve` as the core; a local HTTPS server as the Slack incoming
webhook; and an in-process fake of the GitHub REST calls the inbox makes.

## 1. Verdict

**Nearly**, for a small team on one owner key with GitHub as the decision
channel. **Not yet** for decisions in Slack, or for several people sharing
machine approval.

## 2. What worked

- Both pinned binaries matched the SHA-256 values in
  [core setup, Binaries and checksums](../core-setup.md#binaries-and-checksums).
  The Beads tarball also matched upstream `checksums.txt`.
- The step 2 to 4 blocks in [core setup](../core-setup.md#steps) ran unchanged
  for the proxy front door.
- `deploy.sh` checked the binary versions and passed the release's gateway
  tests. Then it stopped where this container's network stops (log 1).
- The Caddy profile in [Without Tailscale](../beads-hub.md#without-tailscale)
  validated with `local_certs`. Port 443 served `/install` and `/join`. Port
  10000 answered only the approval paths: `/tools/ready`, `/identity`, `/join`,
  `/install` and `/admin/x` all gave 404.
- Owner-key sign-in worked: a wrong key got 403 and the right key got 303 with a
  session cookie.
- The [Private CA](../client.md#private-ca) install block exited 75 with an
  approval line. After approval, the rerun installed `bdh`. Two engineers'
  machines and the hub host all reported
  `connected=true read=ok write=ok wrapper=current`.
- `bdh setup`, create, claim and close worked. A second engineer's claim on a
  claimed task got `409 already_claimed`.
- Slack activity feed: `activity-feed.json` with `"format": "slack"` posted
  `{"text": "<id> claimed by <machine>/<agent>/<session>: <title>"}` for the
  claim and the close. The first run seeded and posted nothing, as documented.
- Decision to the founder through the `github` channel: a decision gate became
  one issue, assigned to `INBOX_ASSIGNEE`. The founder commented "Provider B"
  and closed the issue, and the gate closed with `Owner answered: Provider B`.
  When an engineer who isn't an approver closed an issue, the hub reopened it.
  When the founder later closed it with no comment, the gate took the
  recommended option.
- `/admin` listed the open gate under "Waiting on you".
- `npm run setup` and `npm run all` passed on a clean checkout: 218 hub tests,
  139 ops tests.

## 3. What made it hard (worst first)

1. **Slack can't carry decisions.**
   [Choose decision channels](../beads-hub.md#choose-decision-channels) offers
   only `github`, `telegram` and `matrix`, and handoff notices accept only
   `telegram` and `matrix`. A Slack team must run the GitHub App inbox for
   decisions and Slack only for the feed. Nothing says that is the intended
   setup for a Slack shop. The only route to a Slack decision channel is writing
   a `DecisionChannel`.
2. **The GitHub inbox has no setup steps.**
   [Human gate alerts](../beads-hub.md#human-gate-alerts) names `inbox-app.env`
   and `inbox-app.pem` and says "issues read/write". It doesn't say how to
   create the App, where the App ID comes from, that the App must be installed
   on the inbox repo, or whether the repo should be private. This is the
   decision path a GitHub startup will pick, and it is the least guided.
3. **One owner key approves every machine.** For six engineers plus agents,
   every machine needs the founder's key or passkey. Nothing tells a team
   whether to share the key or make one person the bottleneck.
   [Made for](../../README.md#made-for) says "one person", which is honest, but
   the proxy path has no second-approver story.
4. **Only three machines can wait for approval per network.** The fourth
   engineer enrolling from the same office got
   `Too many pending requests from this network.` (exit 1). Neither the docs nor
   the quickstart troubleshooting table mention this limit. A team onboarding
   together will hit it.
5. **The hub host must be an enrolled client for answers to land.** Gate answers
   resolve through "this host's `bdh`", and the gate-alerts unit's PATH is
   `~/.local/bin`. [Without Tailscale](../beads-hub.md#without-tailscale) step 5
   says to approve the hub host's own machine but not why.
   [Core setup](../core-setup.md#steps) leaves it out. Skip it and the founder
   answers on GitHub but the gate never closes.
6. **Gateway startup errors hide the cause.** With `current/core/bd` missing,
   `hub.js automation` printed only "Beads Hub startup failed. Check the
   release, project metadata, and listener configuration." Finding the cause
   meant reading `hub/hub.js`.
7. **Caddy's user is unclear.** The front-door table in core setup says "Caddy
   run as root". The runbook's root path,
   `/var/lib/caddy/.local/share/caddy/...`, belongs to the apt package's `caddy`
   user. Run as root with `local_certs`, Caddy also added its root to the system
   trust store, which the client docs say never to do. This doesn't matter with
   ACME on a real domain, but it confuses a dry run.
8. **The real-domain ACME path is the persona's exact path, and it is listed
   under [Not verified here](../core-setup.md#not-verified-here).**
9. **The Slack feed shows nothing between claim and close.** A gate waiting on
   the founder posts nothing to Slack, and the line's actor carries an agent
   session hash (`<machine>/claude/<12 hex>`), which is noise in a team channel.
10. **Another engineer can reopen a claimed task.** Engineer B's
    `bdh update <id> --status open` on engineer A's claimed task succeeded. The
    assignee stayed A and B still couldn't claim it, but the task went back on
    everyone's `bdh ready` list. Seen with the stock `bd serve` as the core, not
    the patched build.

## 4. Log

| #   | Kind       | Where                                                       | What                                                                                                                                                                                                            |
| --- | ---------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Env        | `hub/prepare-core.sh`                                       | `codeload.github.com` was blocked here (403), so deploy stopped before building the core. Go here was 1.24.7; the toolchain download was never reached. Worked around by running stock `bd serve` as the core.  |
| 2   | Env        | core setup, What you need                                   | No systemd user manager here, so I started Dolt, core and gateway by hand from the unit files' `ExecStart` lines. Timers were run by hand.                                                                      |
| 3   | Stuck      | `hub/hub.js`                                                | Gateway exited with the generic "startup failed" message. The cause was the missing `current/core/bd`. Found only by reading the code.                                                                          |
| 4   | Env        | `scripts/refresh-installer.js`                              | Run against a symlinked "release", it rewrote `scripts/beads-agent-setup.js` and added `installer.approval` in the checkout. Deploy runs it in a staged copy, so only a hand-built release hits this. Reverted. |
| 5   | Guess      | core setup, Choose a front door; runbook, Without Tailscale | Ran Caddy as root, from the GitHub release (SHA-512 checked), with a scratch storage path. It added its local root to the system store, so a plain curl to the hub succeeded without the pin.                   |
| 6   | Env        | client guide, Private CA                                    | This container's HTTPS proxy needed `NO_PROXY` and `no_proxy` for the hub name. Not a doc gap; `BEADS_HUB_PROXY` covers the split-proxy case.                                                                   |
| 7   | Credential | runbook, Human gate alerts                                  | A GitHub App (ID, private key, installed on a private inbox repo) is needed for decisions. Not created; faked the REST calls in process.                                                                        |
| 8   | Guess      | runbook, Human gate alerts                                  | No steps for creating the App or choosing its repo. Guessed: issues read/write only, installed on one private repo, founder as `INBOX_ASSIGNEE`.                                                                |
| 9   | Stuck      | runbook, Choose decision channels                           | No Slack decision channel. Settled on `github` for decisions and a Slack webhook for the feed.                                                                                                                  |
| 10  | Credential | runbook, Post an activity feed                              | A Slack incoming webhook URL is needed. Not created; used a local HTTPS stand-in. The docs don't say where in Slack to get one (Slack's own docs cover it).                                                     |
| 11  | Guess      | runbook, Without Tailscale step 5; `hub/inbox.js`           | The hub host must have its own `bdh` for gate answers to resolve. Inferred from "through this host's `bdh`" and the unit's PATH, then enrolled the hub host as a client.                                        |
| 12  | Assumes    | README, Made for; runbook, Without Tailscale                | One owner key, one approver of machines. No guidance for a team.                                                                                                                                                |
| 13  | Stuck      | `hub/enroll.js` (not in docs)                               | The fourth concurrent enrollment from one network was refused: "Too many pending requests from this network." Not in any troubleshooting table.                                                                 |
| 14  | Assumes    | `hub/conventions.md.example`                                | Written for one owner ("`personal` for the owner's own tasks"). Usable, but a team has to rewrite it.                                                                                                           |
| 15  | Guess      | runbook, Post an activity feed                              | Expected a "waiting on founder" line in Slack when a gate opened. Nothing is posted: a gate doesn't change the task's status.                                                                                   |
| 16  | Guess      | client guide, Caller attribution                            | Slack lines read `<machine>/claude/<session hash>`. No setting trims the actor for a team channel.                                                                                                              |
| 17  | Assumes    | core setup, Not verified here                               | Proxy front door with public ACME on a real VPS is still unverified. This run used Caddy's internal CA.                                                                                                         |
| 18  | Guess      | README, What you get ("No duplicated work")                 | A non-holder could set a claimed task back to `open`, which lists it as ready again while the claim stays. Seen on stock `bd serve`.                                                                            |

## 5. Since the earlier rounds

Compared with [startup-slack.md](startup-slack.md) (round 1) and the retests
([solo-telegram-retest.md](solo-telegram-retest.md),
[sovereign-homelab-retest.md](sovereign-homelab-retest.md)), read after writing
the log above.

**Fixed:**

- **No Slack anywhere** (round 1, item 2). The activity feed posts Slack-shaped
  claims and closes from `activity-feed.json`. It is config only, and I saw it
  work end to end against a stand-in webhook.
- **Channels chosen in code** (round 1, item 2). `channels.json` selects them.
  Telegram and Matrix now exist beside GitHub.
- **Teammates' answers undone** (round 1, item 1, partly). `INBOX_APPROVERS`
  lets up to ten logins answer. The hub reopens issues closed by anyone else,
  and I saw that.
- **Tailscale required** (round 1, item 4). The proxy front door with an owner
  key worked here. Without the e2e harness, I deployed the pieces by hand and
  enrolled three machines.
- **Scattered credentials** (round 1, item 8). Core setup's
  [Credentials and config files](../core-setup.md#credentials-and-config-files)
  and [Outbound calls](../core-setup.md#outbound-calls) tables list them,
  `codeload.github.com` included (round 1, item 5).
- **Binary provenance** (retests). Asset names and SHA-256 values are in core
  setup, and both matched.
- **Tailscale wording in the installer** (retests). The proxy-hub install output
  named port 10000 without mentioning Tailscale, and the served client guide
  covers both approval kinds.
- **Owner's estate mixed in** (round 1, item 7). Core setup separates optional
  extras and names the owner's machines as theirs.

**Still open:**

- **No Slack decision channel**, and no Slack target for handoff notices (item 1
  above).
- **Routing decisions by area** (round 1, item 1). Decision 0002 still defers
  it. Every decision goes to the same approver list.
- **One approver for machines** (round 1, item 3): now one owner key, not one
  Tailscale login (item 3 above).
- **GitHub Actions as a client** (round 1, item 6). Still listed as untested in
  core setup.
- **Dispatch is macOS-only** (round 1, section 3). Now stated plainly.
- **No offline or mirrored core source.** `codeload.github.com` and the Go proxy
  are still required at every release (log 1).
- **The quickstart still tells the owner to approve "on your Tailscale
  device".**
- **Public ACME on a real VPS** is still not verified (log 17).

**New this round:**

- The three-pending-per-network enrollment limit isn't documented (item 4, log
  13).
- Nothing says the hub host's own `bdh` is required for gate answers (item 5,
  log 11).
- The generic gateway startup error (item 6, log 3).
- A non-holder can reopen a claimed task (item 10, log 18; stock core only).
