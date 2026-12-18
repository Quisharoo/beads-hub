# Setup friction: sovereign homelab

Bead: hub-16mth. Docs read from the `inbox-channels` branch (the latest design).

**Who:** a privacy-first self-hoster with one always-on Linux box (a Raspberry
Pi 4/5, arm64, or a small x86 home server) on a home LAN. No GitHub account, no
Tailscale, no cloud services. Chat is a self-hosted Matrix homeserver (or Buzz).
Remote access, if any, is plain WireGuard or nothing. Agents are Claude Code or
Codex on a laptop on the same LAN.

**Method:** follow only this repository's docs in a cloud container standing in
for the hub host. No real accounts, tokens, machines or external services. Where
a step needed one, the log says what and why, then carries on as if it existed.

## Log

Every point where I got stuck, guessed, needed a credential or a decision, or
met an assumption about someone else's machines or platforms.

| #   | Step                                                                  | What happened                                                                                                                                                                                                                                                                                                                                                              | Kind                   |
| --- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1   | README "Made for"                                                     | "An owner with an always-on Linux computer and Tailscale". Tailscale is a hosted coordination service with a third-party login (Google, Microsoft, GitHub, Apple or OIDC). First sign the design is not for me.                                                                                                                                                            | Platform assumption    |
| 2   | `npm run setup && npm run all`                                        | Worked first time on Node 22 (x86-64 container). 139 ops tests and all hub tests pass. Fetches from the npm registry only.                                                                                                                                                                                                                                                 | Worked                 |
| 3   | Runbook step 1: binaries                                              | Says "Linux amd64" Beads and Dolt. My Pi is arm64. `scripts/install-binary.sh` pins a `linux_arm64` client, so arm64 is clearly half-supported, but the hub host steps never say whether the core and Dolt run there. Guessed: yes, since upstream ships arm64 Dolt and the core is built from source.                                                                     | Guess                  |
| 4   | Runbook step 1: Go toolchain                                          | Go 1.26.5+ with "toolchain downloads enabled" and the core builds with go1.27.3. That download comes from Google's Go proxy at every release. On a Pi the core build will also take a while each release. Not stated.                                                                                                                                                      | Outbound dependency    |
| 5   | `hub/prepare-core.sh`                                                 | Fetches the Beads source from `codeload.github.com` at release time. Anonymous, so no account, but my hub must reach GitHub to deploy. No mirror or offline-tarball option documented.                                                                                                                                                                                     | Outbound dependency    |
| 6   | Runbook step 2: `deploy.env`                                          | `BEADS_EXPECTED_HOST` is "the node's Tailscale DNS name". I wrote `pi.lan` (placeholder). `BEADS_RELEASE_ORIGIN` accepts any Git URL; I used a placeholder for a self-hosted Forgejo. Good.                                                                                                                                                                                | Decision               |
| 7   | First deploy, run for real with a mode-0600 `deploy.env`              | `hub/deploy.sh` line 57 runs `tailscale status --json` unconditionally and exits 4: `tailscale: command not found`. Nothing in deploy.env turns this off. **Hard stop.** I did not stub Tailscale to go further; everything below is from reading the scripts.                                                                                                             | Blocker                |
| 8   | Runbook step 2: credentials                                           | Needs a gateway token and per-client automation tokens "from your secret store". Would generate with `openssl rand -hex 32` locally. No external credential needed. Fine.                                                                                                                                                                                                  | Credential (local)     |
| 9   | Runbook step 3: `cloud-hook-repos`                                    | Required whenever `enroll.json` exists ("Use an empty file if there are no consumers"). With entries, deploy calls authenticated `gh api` per repo. With an empty file it is skipped. Guessed that an empty file is the whole answer for me.                                                                                                                               | Guess                  |
| 10  | Runbook step 3: deploy from "`main` with the canonical GitHub remote" | The prose says GitHub; the script only checks `BEADS_RELEASE_ORIGIN`. Guessed a Forgejo mirror works. Not tested end to end.                                                                                                                                                                                                                                               | Guess                  |
| 11  | Auto-deploy signing                                                   | The documented path imports `https://github.com/web-flow.gpg`. The alternative, `BEADS_DEPLOY_ALLOWED_SIGNERS` with my own SSH key, fits me better and is one sentence. Fine once found.                                                                                                                                                                                   | Worked (on paper)      |
| 12  | Runbook step 4: routes                                                | Private gateway, approvals and CLI API are all exposed with `tailscale serve`. No reverse-proxy (Caddy, nginx) or plain-LAN equivalent is given.                                                                                                                                                                                                                           | Blocker                |
| 13  | Approvals (`hub/enroll.js`)                                           | `/admin` and `/approve/:id` require `X-Forwarded-Host` to equal `<host>:10000` and `Tailscale-User-Login` to equal the owner. A reverse proxy could set both headers, but then "owner identity" is whatever the proxy says. The docs never discuss this, so I would be guessing at the security model of the one screen that admits machines. I would not ship that guess. | Blocker / decision     |
| 14  | Client installer (`scripts/install.sh`)                               | Accepts only an approval link of the exact form `https://<host>:10000/approve/<32 hex>`. Port and scheme are fixed, so a different front door breaks enrolment, not just approval.                                                                                                                                                                                         | Blocker                |
| 15  | TLS                                                                   | Clients call `https://<host>` with plain curl. Tailscale supplies certificates. With a `.lan` name I need my own CA or a public domain for Let's Encrypt DNS-01. No install option names a CA bundle; I would rely on curl honouring `CURL_CA_BUNDLE` or the system store and on Go honouring `SSL_CERT_FILE` for `bd`. Unverified.                                        | Guess                  |
| 16  | Client binary download                                                | Every client fetches `bd` from `github.com` / `release-assets.githubusercontent.com`. Anonymous, but my LAN-only laptop must reach GitHub, and there is no "serve the client binary from the hub" option.                                                                                                                                                                  | Outbound dependency    |
| 17  | Decision inbox (`hub/gate-alerts.js`)                                 | Hard-wires `githubChannel`. Needs a GitHub App id, its private key and an `owner/repo`. Without them it logs an error every 20 s and sends nothing. Decision 0002 says agents must never ask in chat, so with no inbox every human gate is silent.                                                                                                                         | Blocker (core feature) |
| 18  | Inbox channel contract (`hub/inbox-contract.js`)                      | Good news. I ran a scratch Matrix-shaped channel (post an event, owner reacts ✅/❌ to answer, thread replies are the text, bot clears a stranger's reaction to "reopen") through `channelContract`. It passed unchanged. The contract fits chat. What is missing is a Matrix channel, and any config to choose a channel: the list is a literal in `gate-alerts.js`.      | Missing piece          |
| 19  | Owner identity on Matrix                                              | `same()` compares the owner case-insensitively. Matrix IDs are case-sensitive in principle but lower-cased in practice, so fine. The real question is trust: the hub must trust my homeserver's word for who reacted. Acceptable for a homeserver I run; worth a sentence in the decision record.                                                                          | Decision               |
| 20  | Buzz                                                                  | The repo says nothing about Buzz and I did not contact it. Cannot judge fit beyond "the contract asks for post, read, reopen and retire; any chat with reactions or replies and an API can do that".                                                                                                                                                                       | Unknown                |
| 21  | Handoff wake (`handoff-wake.json`)                                    | A plain webhook. Could point at a local Matrix bot or ntfy. Works for me as written.                                                                                                                                                                                                                                                                                       | Worked (on paper)      |
| 22  | ChatGPT and Claude connectors                                         | Need public HTTPS reachable from the vendors' clouds (Funnel). Out of scope for me by choice; noted only because the README sells it as a main entry point.                                                                                                                                                                                                                | Platform assumption    |
| 23  | Ops-sync, auto-merge, dispatch, weekly (decisions 0001, 0005; `ops/`) | Built on GitHub PRs and checks, Codex review, Better Stack heartbeats, Sentry, TestFlight, Xcode Cloud, and launchd jobs on "the Pro" with a "NAS". None apply. Guessed they are optional because nothing in deploy enables ops-sync without `ops.json`. The runbook does not say which sections are core and which are the author's own loop.                             | Guess / assumption     |
| 24  | Runbook "Recovery" / "Coach trace payloads"                           | Describes the author's machines (hel, the Pro, the NAS) as if every reader has them.                                                                                                                                                                                                                                                                                       | Platform assumption    |
| 25  | Resource budget                                                       | The slice is capped at 1152 MiB. Fine on a 4 GB Pi; tight on 2 GB once the OS, a homeserver and the release build share it. Not mentioned.                                                                                                                                                                                                                                 | Guess                  |

## 1. What worked

- **Local checks.** `npm run setup && npm run all` passed first time on Node 22:
  lint, types, Prettier, secret scan, hub tests and 139 ops tests. No account
  needed beyond the npm registry.
- **The core is self-hosted for real.** Dolt and Beads stay on loopback, every
  token is generated locally, digests not secrets go in the registries, and
  backups are local Dolt snapshots. Nothing in the data path phones home.
- **Release origin and signing are platform-neutral.** `BEADS_RELEASE_ORIGIN`
  takes any Git URL and `BEADS_DEPLOY_ALLOWED_SIGNERS` takes my own SSH key, so
  a self-hosted forge with signed commits fits.
- **The decision inbox is designed to be swapped.** The `DecisionChannel` type
  and `channelContract` tests are exactly the seam a Matrix bridge needs. A
  scratch Matrix-shaped channel passed the contract with no changes to it.
- **Webhooks are generic.** Handoff wake POSTs `{label, ids}` with no content or
  secret, so a local Matrix bot can receive it.
- **arm64 clients** are pinned with checksums in `scripts/install-binary.sh`.

## 2. What made it hard, worst first

1. **Tailscale is load-bearing, not a transport choice.** `hub/deploy.sh` exits
   before doing anything if `tailscale status` fails. Approval requires the
   `Tailscale-User-Login` header, and the installer only accepts approval links
   on `:10000`. There is no documented reverse-proxy or WireGuard path, and the
   approval check is the security boundary, so faking it is not a reasonable
   guess. Without a Tailscale account I cannot deploy or enrol a single machine.
2. **The decision inbox only speaks GitHub.** `gate-alerts.js` builds the
   channel list in code from a GitHub App. With no GitHub account every human
   gate goes nowhere, and decision 0002 forbids the fallback of asking in chat.
   The inbox is what the README calls "Only decisions reach you", so this
   removes a headline feature, not an extra.
3. **No TLS story without Tailscale.** Clients assume a publicly trusted
   certificate on the hub name. A homelab with a private CA or `.lan` names has
   to guess how curl and Go pick up a custom CA.
4. **Unannounced outbound calls at release and install time.** GitHub
   (`codeload`, release assets) for the core source and client binary, and
   Google's Go proxy for the toolchain. None need an account, but an
   egress-filtered or offline LAN breaks, and the docs give the proxy allowlist
   only for cloud containers.
5. **The runbook mixes the product with the author's estate.** Auto-merge, Codex
   review, ops-sync, Better Stack, Sentry, TestFlight, "hel", "the Pro" and "the
   NAS" sit beside the steps every hub needs. It took reading scripts to decide
   what was safe to skip.
6. **arm64 hub support is unstated.** Clients are arm64-ready; the hub steps say
   amd64 only, and a Pi builds the Go core on every release.

## 3. What my platform needed that the hub has no answer for

- **A non-Tailscale front door.** A supported way to run the private gateway and
  approval page behind my own reverse proxy or WireGuard, with an owner check
  that does not come from Tailscale: for example a local passkey or client
  certificate on `/admin`, and a configurable approval URL in the installer.
- **A Matrix decision channel,** and a config file that picks the channel, so
  `gate-alerts.js` does not need editing. The contract already allows it; the
  channel and the selector do not exist. Buzz would need the same.
- **A custom CA option** for `bdh`, the installer and the `bd` client.
- **Air-gapped releases and clients:** build the core from a local source
  tarball and serve the pinned `bd` client binary from the hub itself.
- **A "core only" section** in the runbook that names the minimum hub (Dolt,
  core, gateway, backups, approvals, inbox) and marks everything else as the
  author's optional loop.
- **A stated hardware floor** for arm64 hosts.

## 4. Verdict

Not yet. The core is the thing I want: a task list for my agents on a box I own,
with local tokens, local backups and attribution. The inbox's new channel
contract shows the author expects other platforms, and a Matrix channel would
pass it today. But today I cannot get past the first deploy without a Tailscale
account, I cannot approve a machine without Tailscale's identity header, and the
only way a decision reaches me is a GitHub issue. Those are the two accounts I
set out not to have. I would watch the project, and come back when deploy and
approval have a documented non-Tailscale path and there is a channel I can host
myself. If only one of the two lands, the front door matters more: without it
nothing connects at all.
