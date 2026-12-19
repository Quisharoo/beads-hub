# Setup friction round 3: an open-source team on Discord

Bead: hub-86nf8. Blind run against `main` (commit 8fcc0fd) in a disposable Linux
cloud container with no systemd user manager and no Tailscale.

**Persona.** Maintainers of an open-source project who coordinate on Discord.
Contributors' agents need hub access. Maintainers want a Discord activity feed
and decisions in a place they all see.

**Ground rules.** Only this repository and its docs. No real accounts, tokens or
machines. Where a step needed one, it is logged and the run carried on with a
fake.

## 1. Verdict

Nearly, for a Discord activity feed and contributor machines behind a Caddy
proxy. Not yet for decisions on Discord: there is no Discord decision channel.

## 2. What worked

- **Binaries and checksums.** The Beads v1.4.0 and Dolt v2.7.5 amd64 tarballs
  matched the SHA-256s in core-setup "Binaries and checksums". Beads also
  matched upstream `checksums.txt`. Both print the version strings deploy
  expects.
- **Repo checks.** `npm run setup` and `npm run all` passed on Node 22.23: 218
  hub tests and 139 ops tests.
- **Config for the proxy front door.** I wrote `deploy.env` (3 lines),
  `gateway-token`, `core-tokens`, `automation.json`, an owner-key `enroll.json`,
  `cli.json` and `cloud-hook-repos` exactly as core-setup steps 2 to 4 say.
  `deploy.sh` accepted them and ran 176 gateway tests before it stopped on the
  network (see 3.1).
- **Discord activity feed.** With `{"url": "https://…", "format": "discord"}` in
  `activity-feed.json`, I ran `hub/activity-feed.js` against a fake core and a
  local HTTPS "Discord" (throwaway CA through `NODE_EXTRA_CA_CERTS`). The first
  run seeded and sent nothing. A claim and a close each posted one
  `{"content": "<id> claimed by <machine>: <title>"}`. No description or notes
  were sent.
- **More than one maintainer can answer a decision.** I drove `syncInbox` with a
  Discord-shaped in-memory channel and two approver ids. A close by a stranger
  was reopened and logged. A close by the second maintainer resolved the gate.
  The check is in the core, against ids pinned in operator config. It does not
  depend on a chat role.
- **No Tailscale needed.** The Caddy profile, owner key, passkeys and the
  front-door e2e workflow (`scripts/e2e/proxy-front-door.sh`) cover the whole
  path without Tailscale.

## 3. What made it hard, worst first

1. **No Discord decision channel.** In runbook "Choose decision channels" the
   channels are `github`, `telegram` and `matrix`. `{"channel": "discord"}` in
   `activity-feed.json` fails with `channel "discord" is unknown`. The only
   guide to writing one is one sentence ("implement `DecisionChannel` …").
   Nothing covers bot permissions, buttons versus polling, or how to map Discord
   user ids. So decisions go to a GitHub inbox or a Matrix room, not to the
   place the team works.
2. **Deploy can't finish in a locked-down container and has no preflight.**
   `hub/prepare-core.sh` fetches the Beads source from `codeload.github.com`,
   which this sandbox's proxy refused (403). The docs list this host under
   "Outbound calls", but deploy only gets there after `npm ci` and the gateway
   tests. It never checks Go 1.26.5+, `systemctl --user` or the other required
   tools up front (`hub/deploy.sh` has no check for them). This container has Go
   1.24.7 and no user bus, so it would have failed later anyway.
3. **Approving machines uses one shared owner identity.** Owner-key approval is
   one key. Passkeys all register as user `owner` (`hub/passkey.js`), and only
   the key can add one. To let every maintainer approve contributors, the team
   has to share the key. Nothing records which maintainer approved which
   machine.
4. **Decisions don't say which maintainer answered.** The resolution text is
   "Owner chose: …" even when a second approver answered (`hub/inbox.js`,
   `answerOf`). The accepted text also says "inbox issue closed" on every
   channel.
5. **Tailscale wording on the proxy path.** Quickstart step 1 ("open the link on
   your Tailscale device"), runbook "Approval codes for people, agents and
   apps", "Optional public CLI installation" and "Approve on a phone" all assume
   Tailscale. Runbook "Without Tailscale" says this isn't covered yet.
6. **Can a contributor's agent answer a gate?** The `/admin` page says "Answer
   any agent, or run `bdh gate resolve`". The docs don't say whether a
   contributor's work scopes allow that. With contributors you don't fully
   trust, that decides whether decisions should live in the hub at all. The gate
   recipe itself is only in `hub/conventions.md.example`.
7. **GitHub inbox for an org.** Core-setup "Optional extras" says the inbox uses
   "a private repo". The runbook doesn't say whether the repo and App belong to
   the org or a person. A public project repo would make decisions public.
8. **The owner key is echoed.** Core-setup step 4 (proxy) runs `echo "$key"`.
   When an agent runs the setup, the key lands in its transcript. I wrote it to
   a file instead.
9. **Public join links and contributor access.** The docs still don't say
   whether posting `/join` in a public Discord is safe, or what a full request
   queue does. There is no read/claim/comment preset and no expiry for
   short-lived contributors.
10. **Contributor clouds and CI.** A private CA doesn't work with cloud
    containers or `scripts/join.sh` (runbook "Without Tailscale"). A GitHub
    Actions client is not documented (core-setup "GitHub Actions as a client").
    For contributors, use a public ACME certificate.

## 4. Log

| #   | Kind       | Where                                                             | What                                                                                                                           |
| --- | ---------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Env        | core-setup step 1                                                 | Running `bd version` and `dolt version` by hand to check them contacted the metrics host and the Dolt version check (blocked). |
| 2   | Credential | core-setup step 4 (proxy)                                         | Owner key needed. Made a throwaway one. The doc's `echo "$key"` prints it, so I wrote it to a file instead.                    |
| 3   | Stuck      | core-setup step 5, `hub/prepare-core.sh`                          | The Beads source fetch from `codeload.github.com` got a proxy 403. Deploy stopped after npm ci and 176 passing tests.          |
| 4   | Env        | core-setup "What you need"                                        | No systemd user manager and Go 1.24.7 here. Deploy doesn't check either up front.                                              |
| 5   | Stuck      | `hub/hub.js automation`                                           | Started the gateway by hand with my config: "startup failed" (no core). No `/join`, `/admin` or client install possible.       |
| 6   | Credential | runbook "Without Tailscale"                                       | A public DNS name, Caddy as root and open ports 443/10000. Not created.                                                        |
| 7   | Credential | runbook "Post an activity feed"                                   | A Discord webhook URL. Faked with local HTTPS and a throwaway CA. Worked.                                                      |
| 8   | Stuck      | runbook "Choose decision channels"                                | No Discord decision channel. A Discord bot token would be needed to write one. Not created.                                    |
| 9   | Guess      | runbook "Choose decision channels"                                | Picked Matrix or a GitHub inbox for decisions. Matrix needs a bot account token; GitHub needs an App and its key.              |
| 10  | Guess      | core-setup "Optional extras", runbook "Human gate alerts"         | Whether the inbox repo belongs to the org or a person, and whether it must be private.                                         |
| 11  | Guess      | `hub/inbox.js` `answerOf`                                         | Which maintainer decided: the record says "Owner".                                                                             |
| 12  | Assumes    | runbook "Without Tailscale" step 6, `hub/passkey.js`              | One owner identity for machine approval. Maintainers must share the key.                                                       |
| 13  | Assumes    | quickstart step 1, runbook "Approval codes", "Approve on a phone" | Tailscale device wording on the proxy path.                                                                                    |
| 14  | Guess      | `/admin` "Waiting on you", client guide                           | Whether a contributor's work scopes can run `bdh gate resolve`.                                                                |
| 15  | Guess      | `hub/conventions.md.example`                                      | Gate JSON shape is only in the example file. Copied it into a fake ask.                                                        |
| 16  | Guess      | runbook "Optional public CLI installation"                        | Whether a public `/join` link in Discord is safe, and how the queue behaves under abuse.                                       |
| 17  | Guess      | approval page                                                     | No contributor preset or expiry. Would tick read, claim and comment by hand.                                                   |
| 18  | Assumes    | runbook "Without Tailscale" (end)                                 | Private CA not supported for cloud containers or `join.sh`. Contributors' cloud agents need public ACME.                       |
| 19  | Assumes    | core-setup "GitHub Actions as a client"                           | No recipe for contributor CI.                                                                                                  |
| 20  | Assumes    | decisions 0001 and 0002, runbook "Where the watch list lives"     | Mentions the owner's other repo and machines. `auto_merge_author` is one login.                                                |
| 21  | Stuck      | quickstart steps 1 to 4                                           | No running hub, so I couldn't run client enrolment, `bdh setup`, raising a gate with `bdh` or `/admin`. Relied on hub tests.   |

## 5. Since earlier rounds

Compared with [oss-discord.md](oss-discord.md) (round 1) and the later retests.

**Fixed**

- More than one approver for decisions: `INBOX_APPROVERS` (up to ten),
  `TELEGRAM_APPROVERS` and `MATRIX_APPROVERS`, checked in the core. I confirmed
  it with a second maintainer and a stranger.
- No role-based adapter needed: approvers are stable ids in operator config.
- The channel contract is on `main` (`hub/channels.js`,
  `hub/inbox-contract.js`), with Matrix and Telegram as worked examples.
- No Tailscale needed: proxy front door, owner key, passkeys and an e2e workflow
  (decision 0007).
- Discord gets an activity feed (`format: "discord"`). It works against a fake
  webhook.
- Core-setup now lists every outbound host, the binaries' checksums and the
  timers a default deploy starts.

**Still open**

- No Discord decision channel, and only a one-line guide to writing one.
- One owner identity for machine approval (shared key; passkeys are all
  "owner"). `BEADS_GITHUB_OWNER_ID` and `auto_merge_author` are still single.
- Decision records say "Owner", not which approver. The "inbox issue closed"
  wording is used on every channel.
- Unclear whether the GitHub inbox repo belongs to the org or a person.
- No guidance on public join links. No contributor preset or expiry.
- Tailscale wording in the quickstart and approval sections.
- The hub needs a systemd host. The docs and decisions still mention the owner's
  own machines and repos.
- New this round: deploy has no preflight for Go, systemd or the network, and
  the core-setup owner-key step echoes the key.
