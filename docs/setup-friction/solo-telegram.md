# Setup friction: solo developer, Telegram, no Tailscale

Bead: hub-16mth. Written from a trial setup on the `inbox-channels` branch
(commit 73f54d5, "Make the decision inbox a channel contract with GitHub as its
first channel"), using only this repository and its docs.

**Persona.** One developer with a laptop and a cheap Linux VPS, running Claude
Code and Codex agents. They live in Telegram and want each decision to arrive
there as a message with buttons. They don't use Tailscale.

**Ground rules of the trial.** It ran in a disposable cloud container. No real
external service was contacted, no machine was enrolled and no account or token
was created. Where the setup needed one, the [log](#log) records what it was and
why, and the trial carried on as if it existed.

## 1. What worked

- **The checkout builds and its checks pass.** `npm run setup` and `npm run all`
  ran clean on Node 22.23: 166 Node tests and 139 Python tests passed, along
  with lint, types and the secret scan. Nothing needed a hub, Tailscale or a
  credential to get this far.
- **The decision channel contract is a real extension point.** On this branch
  `hub/inbox.js` defines a `DecisionChannel` with six members (`name`, `owner`,
  `open`, `read`, `reopen`, `retire`), and `hub/inbox-contract.js` runs any
  channel through the owner-only rules. The design already expects buttons:
  `Reading.choice` holds a picked option, and `inbox.spec.js` includes an
  in-memory "chat adapter" harness. As a scratch experiment (not part of this
  PR), a Telegram channel of about 90 lines (`sendMessage` with an inline
  keyboard, `getUpdates` for button presses and replies,
  `editMessageReplyMarkup` to reopen or retire) passed `channelContract` against
  a fake Bot API on the first run. The owner-only check is a good fit for
  Telegram: the owner is a numeric user ID, and a non-owner's press is undone.
- **Decision JSON fits buttons.** A decision gate carries `question`, `why` and
  `options[]` with one `recommended`. That maps directly onto a Telegram message
  plus one button per option, with the recommended option first.
- **The client side looks right for my agents.** `bdh setup` installs both
  Claude Code and Codex session hooks. The claim, heartbeat and close loop in
  the quickstart is short. Self-updating clients mean the laptop stays in step
  with the VPS without me doing anything.
- **Outbound-only operation is mostly possible.** The gate sync polls instead of
  receiving webhooks, and dispatch and ops-sync pull too. A Telegram channel can
  use `getUpdates`, which needs no public ingress on the VPS.
- **The docs are honest about scope.** The README's "Made for" section says the
  hub assumes an always-on Linux box and Tailscale. I knew early where I would
  hit walls.

## 2. What made it hard, worst first

1. **Tailscale is not optional anywhere on the owner's side.** This blocked the
   whole setup.
   - `hub/deploy.sh` exits 2 unless `tailscale status --json` reports a DNS name
     that matches `BEADS_EXPECTED_HOST`. Without Tailscale there is no first
     deploy, and so no hub.
   - Every approval (new machines, cloud keys, apps, OAuth connectors) happens
     on the private `/admin` page. `hub/enroll.js` accepts it only on the Serve
     socket, with `X-Forwarded-Host` set to `<host>:10000` and
     `Tailscale-User-Login` equal to the owner. No other way to prove "this is
     the owner" exists.
   - Public install and MCP ingress both go through `tailscale funnel`. No
     documented path uses an ordinary reverse proxy with a certificate on a VPS
     that already has a public IP.
   - A workaround is possible: a reverse proxy with its own authentication could
     inject those two headers onto the socket. But the runbook says "Only
     Tailscale Serve may supply the Tailscale-User-Login header there". Doing
     that would mean building my own security boundary by hand, so I did not try
     it.
2. **Decisions can't reach Telegram yet, and the contract wouldn't catch the
   part that breaks.**
   - `hub/gate-alerts.js` builds the channel list as
     `[githubChannel(config, send)]` and reads only `inbox-app.env` and
     `inbox-app.pem`. Without those files it logs an error and sends nothing. No
     setting selects another channel, so Telegram needs a code change. Meanwhile
     I'd need a GitHub App, a private inbox repo and the GitHub mobile app just
     to see decisions at all.
   - `beads-hub-gate-alerts.service` is a `Type=oneshot` that runs every 20
     seconds, so a channel's in-memory state dies with each run. Telegram hands
     out each update until the next `getUpdates` call confirms it with a higher
     offset. A channel that keeps button presses in memory, as my prototype did,
     would confirm and then forget them, and answers would be lost.
     `channelContract` drives one long-lived harness, so it passed anyway. A
     real Telegram channel needs to store its update offset and its readings
     beside `gate-alerts-inbox.json`. The contract should test a restart between
     the press and the next sync.
   - `Reading.link` must say "where the owner can reread the decision". A
     message in a private bot chat has no URL, so my prototype returned a
     non-clickable `telegram:<chat>/<message>`. The receipt ("Check … for the
     current decision") then points agents at nothing they can open.
   - Telegram expects `answerCallbackQuery` soon after a button press, or the
     button keeps spinning. A 20-second poll means up to 20 seconds of spinner
     after each tap. The contract has no acknowledgement step.
   - A bot can't use `getUpdates` while it has a webhook set, and only one
     process should poll it. If I already have a bot for something else, the hub
     needs its own. The docs would need to say so.
3. **The VPS can't resolve gates until it is enrolled, and enrolling needs
   Tailscale.** The gate-alerts unit says "The inbox answers gates through this
   host's `bdh`", so the hub host needs its own enrolled client. Enrolling it
   needs an approval on `/admin`, which needs item 1. With no Tailscale, even a
   working Telegram channel could post decisions but never apply my answers.
4. **The runbook is written for one specific estate.** To get the core services
   running I had to pick the generic steps out from steps tied to the owner's
   own machines and services:
   - "the Pro", "the NAS" and hel (coach OTLP archive), all owner machines;
   - macOS and launchd for dispatch (`docs/dispatch.md`,
     `ops/install-dispatch.sh`, `.plist` templates), with no Linux or systemd
     equivalent. My laptop could be either;
   - Better Stack heartbeats, Sentry, TestFlight and Xcode Cloud in ops-sync;
   - decision 0002 naming the owner's own inbox repo and GitHub App.

   None of these is wrong for the owner, but no page says "minimum hub: these
   units, these files; everything else is optional".

5. **Credentials and config files are spread across the runbook.** A minimum
   private hub needs at least seven secrets or config files in
   `~/.config/beads-hub`, each in a different section, with no single checklist
   (see the [log](#credentials-and-accounts-i-would-have-needed)). I built the
   list by reading all 757 lines of the runbook.
6. **Auto-deploy assumes GitHub merges and a key I'd have to choose.** It runs
   only signed commits on main and suggests trusting GitHub's web-flow key, or
   merging locally with my own signed key. It also uses authenticated `gh api`
   on the VPS to check consumer repos listed in `cloud-hook-repos`. A solo
   developer can do all of that, but it is a policy decision with no default for
   one person and one repo. I'd pick "my own SSH signing key, local merges", but
   that was a guess.
7. **The resource budget is tight for a cheap VPS.** The slice is capped at
   `MemoryMax=1152M` (Dolt 768M alone), and release preparation builds the core
   from source with Go 1.26.5+ and a go1.27.3 toolchain download, on the VPS. A
   1 GB VPS can't run this. A 2 GB one can, but the build competes with the
   running services. No prebuilt core or minimum spec is documented.
8. **The systemd user manager needs lingering, which isn't mentioned.** The
   whole hub runs under `systemctl --user`. On a stock VPS the user manager
   stops at logout unless `loginctl enable-linger <user>` is run, and then the
   timers stop with it. The runbook says "the systemd user manager [is]
   available" and nothing more. This is a guess from general Linux knowledge,
   since I couldn't test it: the container has no user bus ("Failed to connect
   to bus").
9. **Handoff wake assumes agents have a URL.** `handoff-wake.json` POSTs to a
   per-agent webhook. Claude Code and Codex sessions on a laptop don't expose
   one. For me, the natural wake signal is again a Telegram message, which the
   hub doesn't offer.
10. **This container's own limits (not the hub's fault).**
    `scripts/contract/fetch.sh` failed with 403 on `codeload.github.com` because
    of this environment's network allowlist, so the real-core contract test
    didn't run. There is also no Tailscale and no systemd user bus, so
    `deploy.sh` wasn't attempted.

## 3. What my platform needed that the hub has no answer for

- **A Telegram decision channel**, selected by configuration in
  `gate-alerts.js`, with a persisted update offset and readings, a fast
  `answerCallbackQuery`, and a clear answer for `Reading.link` when the platform
  has no URLs.
- **Owner approvals without Tailscale.** The decision inbox and the enrollment
  approval are two separate systems: one is a channel, the other a
  Tailscale-only web page. For me, "approve machine laptop-2, code ABCD-EFGH-…"
  should be one more Telegram message with Approve and Deny buttons, sent to the
  same owner identity the channel contract already checks.
- **A non-Tailscale ingress profile:** a public VPS behind a standard reverse
  proxy with an ACME certificate. That means `deploy.sh` checks a configured
  hostname rather than `tailscale status`, and the private admin surface is
  reached another way (an SSH tunnel would be enough for me).
- **Waking agents by Telegram** for handoffs and finished verifications, instead
  of an agent-hosted webhook.
- **Dispatch on Linux** (systemd), or a statement that dispatch is macOS-only
  and optional.
- **A "small VPS" profile:** a minimum RAM figure, a prebuilt or cross-built
  core, and a list of which units I can leave off (household, public, weekly,
  ops-sync, backups off-host).

## 4. Verdict

Not yet. The ideas are the ones I want: one queue for Claude Code and Codex,
claims that stop duplicated work, and above all a decision inbox with a default
answer, so a decision costs me one tap. On this branch the inbox has become a
contract that a Telegram adapter can pass in an afternoon. But today the hub
can't be deployed or approved without Tailscale, decisions go only to GitHub
issues, and the runbook is a map of someone else's estate. I'd keep watching.
I'd come back once a Telegram channel ships, the contract covers a restart, and
owner approvals can travel through the same channel. At that point, a cheap VPS
plus Telegram looks like a better fit than most hosted alternatives.

## Log

Every point where I got stuck, guessed, needed a credential or a decision, or
found the docs assuming someone else's machines, in the order I hit them.

| #   | Kind       | Where                                      | What happened                                                                                                                                                                            |
| --- | ---------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Assumes    | README "Made for"                          | Requires Tailscale on the owner side. Flagged before starting.                                                                                                                           |
| 2   | Stuck      | `docs/quickstart.md`                       | "If you are the owner, open the link on your Tailscale device." There is no other approval path.                                                                                         |
| 3   | Stuck      | runbook "Private first release" step 2     | `BEADS_EXPECTED_HOST` is "the node's Tailscale DNS name", and `deploy.sh` checks it against `tailscale status`. Carried on as if a tailnet existed.                                      |
| 4   | Decision   | runbook step 1                             | Which VPS size? The slice needs about 1.2 GB plus a Go build. Assumed 2 GB.                                                                                                              |
| 5   | Guess      | runbook step 1                             | "systemd user manager available": assumed `loginctl enable-linger` is needed. Not documented.                                                                                            |
| 6   | Decision   | runbook step 2, `deploy.env`               | `BEADS_RELEASE_ORIGIN`: my fork or upstream? Assumed my own fork, since auto-deploy trusts it.                                                                                           |
| 7   | Credential | runbook step 2                             | Gateway token (`gateway-token`, `core-tokens`): 32 random bytes, generated on the VPS.                                                                                                   |
| 8   | Credential | runbook intro                              | Dolt root password: generated by deploy into `dolt-credentials`. Nothing to do, but it is the only copy, so it needs a backup decision.                                                  |
| 9   | Decision   | runbook step 3                             | `cloud-hook-repos`: list which repos? Assumed empty at first.                                                                                                                            |
| 10  | Decision   | runbook step 3, auto-deploy                | Which commit signers to trust: GitHub web-flow, or my own key? Guessed my own SSH key with local merges. Needs `BEADS_DEPLOY_ALLOWED_SIGNERS`.                                           |
| 11  | Credential | runbook step 3                             | `gh` authenticated on the VPS for the consumer-hook check: a GitHub token with repo read access.                                                                                         |
| 12  | Stuck      | runbook step 4                             | `tailscale serve` routes for 10000 and 10443. No non-Tailscale equivalent.                                                                                                               |
| 13  | Credential | runbook "Optional public CLI installation" | `enroll.json` needs "the owner's exact Tailscale login". I have none.                                                                                                                    |
| 14  | Stuck      | `hub/enroll.js` (`/admin`)                 | Approval requires the `Tailscale-User-Login` header. Considered a header-injecting reverse proxy. Rejected as unsupported and risky.                                                     |
| 15  | Stuck      | `hub/gate-alerts.js`                       | Only GitHub is wired in. To see decisions at all I'd need: a GitHub App (ID and private key), a private inbox repo, the App installed with issues read/write, and the GitHub mobile app. |
| 16  | Credential | Telegram (not in hub)                      | Bot token from BotFather, the owner's numeric Telegram user ID, and the chat ID. Would live in, say, `inbox-telegram.env`, mode 0600.                                                    |
| 17  | Guess      | `hub/inbox-contract.js`                    | Whether the contract covers state across oneshot runs. It doesn't. Found by reading the unit file after my prototype passed.                                                             |
| 18  | Guess      | `Reading.link`                             | What a Telegram link should be. There's no URL for a private chat, so used a `telegram:` pseudo-link.                                                                                    |
| 19  | Stuck      | gate-alerts unit comment                   | The VPS needs its own enrolled `bdh` to resolve gates. That loops back to #14.                                                                                                           |
| 20  | Assumes    | runbook "Revocation and recovery"          | Coach OTLP archive "runs daily on the Pro" with a NAS. Owner's machines. Skipped.                                                                                                        |
| 21  | Assumes    | `docs/dispatch.md`                         | Dispatch is macOS/launchd only. Skipped. Agents would claim work by hand instead.                                                                                                        |
| 22  | Assumes    | runbook ops sections                       | Better Stack, Sentry, TestFlight, Xcode Cloud. Owner's services. Skipped.                                                                                                                |
| 23  | Credential | runbook "When ops-sync itself fails"       | Optional Better Stack heartbeat URL. Skipped.                                                                                                                                            |
| 24  | Stuck      | runbook "Wake an agent"                    | A per-agent webhook URL. My laptop agents have none.                                                                                                                                     |
| 25  | Credential | runbook "ChatGPT and Claude"               | `oauth-signing-key` (32 random bytes) for connectors. Not needed for this persona. Skipped.                                                                                              |
| 26  | Env        | `scripts/contract/fetch.sh`                | 403 from `codeload.github.com` through this container's proxy. The real-core contract test didn't run.                                                                                   |
| 27  | Env        | container                                  | No Tailscale binary and no systemd user bus. `deploy.sh` not attempted.                                                                                                                  |

### Credentials and accounts I would have needed

For a minimum private hub plus decisions on my phone:

| What                                       | Why                                                   | Where it would live                            |
| ------------------------------------------ | ----------------------------------------------------- | ---------------------------------------------- |
| A Tailscale account and node (today)       | Deploy host check, approvals, Serve and Funnel routes | VPS and phone                                  |
| Gateway token                              | Gateway to core                                       | `gateway-token`, `core-tokens`                 |
| Dolt root password                         | Core and backups (generated by deploy)                | `dolt-credentials`                             |
| Commit-signing key (SSH or GPG)            | Auto-deploy runs only signed main commits             | `allowed-signers` or `deploy-gnupg/`           |
| GitHub token for `gh` on the VPS           | Consumer-hook check before each deploy                | `gh` config on the VPS                         |
| GitHub App ID and private key, inbox repo  | The only decision channel today                       | `inbox-app.env`, `inbox-app.pem`               |
| Telegram bot token, owner user ID, chat ID | The channel I actually want (not supported yet)       | a new `inbox-telegram.env`, mode 0600          |
| One enrollment per machine (laptop, VPS)   | `bdh` on each, including the VPS for gate answers     | generated by each client, approved on `/admin` |
