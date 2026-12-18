# Setup friction retest: solo developer, Telegram, no Tailscale

Bead: hub-16mth. A retest of the persona in
[solo-telegram.md](solo-telegram.md), run against `main` at dc2ed3c ("Add
core-only setup page and link it from the README and runbook"). It used only
this repository and its docs, starting from [core setup](../core-setup.md). I
read the earlier report only after finishing the attempt.

**Persona.** One developer with a laptop and a cheap Linux VPS, running Claude
Code and Codex agents. They live in Telegram and want decisions to reach them
there. They don't use Tailscale and won't create a Tailscale account.

**Ground rules.** The trial ran in a disposable cloud container, with a scratch
`$HOME` standing in for the VPS operator account. No real external service was
contacted, no machine was enrolled, and no account or token was created. Where
the setup needed one, the [log](#log) records what and why, and the trial
carried on as if it existed.

## How far I got

1. `npm run setup && npm run all` passed: 178 Node tests and 139 Python tests,
   plus lint, types, Prettier and the secret scan.
2. I wrote every core config file from core setup, steps 2 to 4, under the
   scratch `~/.config/beads-hub`, all mode 0600. I used the runbook's
   [Without Tailscale](../beads-hub.md#without-tailscale) variant instead:
   `BEADS_FRONT_DOOR=proxy`, and an `enroll.json` with `"approval": "owner-key"`
   and an owner-key digest.
3. `deploy.sh` accepted that config. It got past the `deploy.env` parser, the
   front-door check (no `tailscale` call), the release-origin check and the
   `main` checkout check.
4. I built the pinned `bd` v1.4.0 from the Go module proxy, because this
   container can't reach GitHub release downloads. `deploy.sh` accepted its
   version string. I couldn't get Dolt v2.7.5 that way (see the log), so I put a
   stub `dolt` in place to see the next step.
5. Release preparation then ran in the deploy shell: `npm ci`, all 136 gateway
   tests passed, and the installer was refreshed. It stopped at
   `hub/prepare-core.sh`, which downloads the Beads source from
   `codeload.github.com`. That host returns 403 through this container's proxy.
6. I didn't get past that point. Even with the source, the container has no
   systemd user manager ("System has not been booted with systemd"), so no unit
   could start. Running the gateway by hand (`node hub/hub.js automation`)
   stopped with "Beads Hub startup failed", because no workspace exists without
   a core. The owner-key sign-in flow is covered only by
   `hub/owner-key.spec.js`, which passed.

On a real VPS, steps 5 and 6 are not blocked: GitHub is reachable there and
systemd is present. The steps after that (Caddy, the first approval, `bdh` on
the laptop) are documented, but I couldn't exercise them here.

## 1. What worked

- **Deploying without Tailscale is now real.** `BEADS_FRONT_DOOR=proxy` and
  owner-key approval
  ([decision 0007](../decisions/0007-front-door-without-tailscale.md)) remove
  the blocker behind the earlier report's first three items. The deploy script
  skips `tailscale status` in proxy mode, and it refuses a proxy with
  header-based approval. That is the right safety rail: I can't make the mistake
  the earlier tester refused to make by hand. Nothing else in `hub/`, `ops/` or
  `scripts/` runs a `tailscale` command.
- **The approval model fits a phone-only owner.** One 256-bit key, kept in my
  password manager. The hub keeps only its SHA-256 digest, a 12-hour session
  cookie and a per-address rate limit. The threat model is written down, and so
  are the rejected alternatives. I can approve from my phone's browser over
  plain HTTPS with no VPN app.
- **The Caddy profile is short and specific.** It routes only `/admin`,
  `/admin/login` and `/approve/*` on 10000, sends 443 to the installer listener,
  and gives core, Dolt and 18133's CLI routes no route. It also says why Caddy
  (it replaces client `X-Forwarded-*` headers).
- **Core setup is the page the earlier report asked for.** It covers the minimum
  units, every config file with its mode, who creates each one and whether it is
  required, the lingering step, and the timers a default deploy turns on that I
  can ignore. I didn't have to read the whole 848-line runbook to build my file
  list.
- **The docs are honest about what's unverified:** RAM floor, arm64, GitHub
  Actions clients. Each one is marked as such, not glossed over.
- **Decision channels are now configuration, and their state is durable.**
  `channels.json` picks channels by name, each channel gets
  `~/.local/state/beads-hub/channels/<name>/`, and `channelContract` now builds
  "a fresh instance every run: answers must survive a restart". The earlier
  report's lost-button-press bug can't pass the contract any more.
- **The deploy script fails loudly and precisely.** Every failure named its line
  and command (`deploy.sh failed at line 151: "$root/bin/bd" --version`). The
  `deploy.env` parser rejected nothing I wrote, and it would have rejected a
  typo.
- **The client side still suits me.** `bdh setup` installs Claude Code and Codex
  hooks, and clients update themselves from the hub.

## 2. What made it hard, worst first

1. **Core setup still says Tailscale is required, and contradicts the runbook
   and code.** This is the first page I'm sent to, and it cost me the most. It
   was merged in #186 right after #188 added the proxy front door. It still says
   "Tailscale is required today", "There is no documented non-Tailscale front
   door … Do not try to bolt one on from this page", and lists "Tailscale
   replaced by anything else (not supported; hub-uqrf8)" under "Not verified".
   Its steps 1, 2, 4, 6 and 7 are Tailscale-only (tailnet DNS name, owner's
   Tailscale login, `tailscale serve`/`funnel`, approve "on a Tailscale
   device"). Following the page literally, my persona stops at the first table.
   I found the way through only because `deploy.sh` mentioned
   `BEADS_FRONT_DOOR`, and that led me to `hub/deploy.env.example` and then the
   runbook. A reader who trusts the page gives up here.
2. **Decisions still can't reach Telegram.** `hub/channels.js` knows one
   channel, `github`. `{"decisions": ["telegram"]}` fails with
   `unknown decision channel "telegram". Known: github`. To see decisions at
   all, I'd still need a GitHub App, a private inbox repo and the GitHub mobile
   app. Telegram needs a new `DecisionChannel` in code, which is outside a setup
   task. Two contract gaps from last time remain:
   - `Reading.link` is still "where the owner can reread the decision". A
     private bot chat has no URL for that.
   - There is still no prompt-acknowledgement step for button presses
     (Telegram's `answerCallbackQuery`), and the sync runs every 20 seconds.
3. **The proxy path needs things core setup never lists.**
   - A public DNS name, which means a domain I own or a dynamic-DNS name. No
     page suggests which.
   - Caddy, installed as root and allowed to bind 443 and 10000. It isn't in the
     tools table.
   - A publicly trusted certificate. The runbook says a custom CA isn't
     supported yet.
   - The proxy steps also live in a different order from core setup's numbered
     steps. I had to merge them myself: step 2 gains `BEADS_FRONT_DOOR`, step 4
     swaps `owner` for `approval` and `owner_key_sha256`, step 6 becomes Caddy,
     and step 7 uses `/admin` with the key.
4. **What clients and the installer tell people still names Tailscale.** In
   proxy mode, `scripts/install.sh` still prints "… $host:10000 on Tailscale".
   The public enroll page says "turn on Tailscale and open the Beads Hub alert".
   `docs/client.md` and the quickstart say the owner approves "on Tailscale".
   The runbook admits this ("installer and connector wording that still names
   Tailscale"), but my laptop agent would read those messages and possibly stall
   on them.
5. **There is no Telegram path for agent wake-ups either.** `handoff-wake.json`
   POSTs `{"label", "ids"}` to a URL. That body isn't a Telegram Bot API call,
   and my laptop agents have no webhook. A small relay that I'd write and host
   would be needed.
6. **Getting the binaries is left to me.** Core setup says "download … verify
   the upstream checksums". It doesn't give the asset names or the checksums,
   and the runbook still says "Linux amd64" only. While building `bd` from
   source as a container workaround, I found that the Go module is
   `github.com/steveyegge/beads`, not `gastownhall/beads`. I couldn't fetch Dolt
   v2.7.5 from the Go module proxy, because its tags don't match its `go/`
   module path. On a real VPS the release downloads would work, but a source
   build is not a fallback.
7. **Auto-deploy signers are still my decision with no default.** The timer
   ships enabled, refuses to deploy without signers, and files a bead. A solo
   developer merging their own PRs still has to choose between GitHub's web-flow
   key and their own signing key with local merges.
8. **Small VPS sizing is still unmeasured.** The 1152 MiB slice ceiling plus a
   Go build in the deploy shell means I'd buy a 2 GiB VPS on a guess. Core setup
   now says so honestly, but it is still a guess.
9. **Small doc drift.**
   - Runbook step 1 says the core is built "unpatched". `hub/prepare-core.sh`
     applies `core-memory-author.patch`.
   - Both pages ask for Go 1.26.5+. The build sets `GOTOOLCHAIN=go1.27.3` and
     downloaded it fine from this container's Go 1.24.7, so the stated floor
     looks stricter than it needs to be. That's a guess; I didn't test older Go.
10. **Dispatch is still macOS-only.** At least core setup now says so plainly
    and marks it optional. My agents would claim work by hand.
11. **This container's own limits (not the hub's fault).** GitHub release
    downloads and `codeload.github.com` return 403, and there is no systemd user
    manager, so nothing past release preparation could run here.

## 3. Compared with the earlier report

### Fixed

- **Tailscale as a hard blocker (earlier items 1 and 3, log 3, 12, 13, 14,
  19).** Proxy front door plus owner-key approval, enforced by `deploy.sh`. The
  hub host can approve its own `bdh` from `/admin` with the key, so the "VPS
  can't resolve gates" loop is gone.
- **Channel chosen in code (earlier item 2, first part).** `channels.json` now
  selects channels by name.
- **Channel state lost between oneshot runs (earlier item 2, log 17).** Each
  channel gets a durable state directory, and the contract tests a fresh
  instance on every run.
- **No minimum-hub page (earlier item 4) and scattered credentials (item 5).**
  Core setup lists the core units, every file, and the optional extras.
- **Lingering not mentioned (earlier item 8).** Core setup's first table and
  step 1 now say it.
- **Dispatch macOS-only without saying so (earlier item 3's ask).** Now stated
  as optional and macOS-only.
- **A non-Tailscale ingress profile (earlier section 3).** The Caddy profile is
  close to what was asked for.

### Still broken

- No Telegram decision channel; GitHub is the only one.
- `Reading.link` assumes a URL, and the contract has no acknowledgement step.
- Owner approvals and decisions are still two systems. Machine approval is a web
  page, not a message in the decision channel.
- Handoff wake needs an agent-hosted webhook; there's no chat wake.
- Auto-deploy signers have no solo default.
- No measured RAM floor and no prebuilt core.
- Dispatch is macOS-only.

### New

- **Core setup contradicts the runbook and code on Tailscale** (item 1 above).
  The newest, most prominent page is the most out of date. It is the worst
  problem in this retest.
- **The proxy path's own prerequisites** (domain, Caddy, public certificate) are
  not in core setup's checklist.
- **Tailscale wording on client-facing surfaces** (installer, enroll page,
  quickstart, client guide) now misleads proxy-mode hubs. Before, it was simply
  true.
- **Binary provenance detail.** No asset names or checksums, and a module path
  that differs from the release repo's name.

## 4. Verdict

Closer, and for the first time I could actually stand it up. A plain VPS with
Caddy and an owner key in my password manager is exactly the shape I wanted, and
the deploy script guards the one dangerous mistake for me. What stops me today
is that decisions still go only to GitHub issues, and the page I'm told to start
from says my setup isn't supported. I'd keep using it, as a shared queue for
Claude Code and Codex on day one, with approvals on my phone's browser. I'd
check GitHub notifications for decisions until a Telegram channel lands. The
channel contract now makes that adapter a well-defined afternoon of work rather
than a redesign. Fix core setup's Tailscale section first: it is a documentation
change, and it is the difference between "not for me" and "works for me".

## Log

Every point where I got stuck, guessed, needed a credential or a decision, or
found the docs assuming someone else's machines or platforms, in the order I hit
them.

| #   | Kind       | Where                                         | What happened                                                                                                                                                                   |
| --- | ---------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Stuck      | `docs/core-setup.md` "What you need"          | "Tailscale: Required today". Per the page, my persona can't proceed.                                                                                                            |
| 2   | Stuck      | core setup "Tailscale is required today"      | "No documented non-Tailscale front door … Do not try to bolt one on." Kept reading anyway.                                                                                      |
| 3   | Guess      | `hub/deploy.sh` line 53                       | Found `BEADS_FRONT_DOOR=tailscale\|proxy` in the code, then the runbook's "Without Tailscale". Assumed the runbook is newer than core setup. Git log confirms #188 before #186. |
| 4   | Decision   | runbook "Without Tailscale" step 1            | A public DNS name for the VPS. I'd need a domain (or dynamic DNS) and an A record. Used `hub.example.test`.                                                                     |
| 5   | Credential | runbook "Without Tailscale" step 2            | Owner key: 32 random bytes, generated on the hub, stored in my password manager. Hub keeps the SHA-256 in `enroll.json`. Generated a throwaway one in the scratch home.         |
| 6   | Decision   | `deploy.env`, `BEADS_RELEASE_ORIGIN`          | My fork or upstream? Used the checkout's origin; a real solo user would point at their own fork.                                                                                |
| 7   | Credential | core setup step 3                             | Gateway token in `gateway-token` and `core-tokens`. Generated with `openssl rand -hex 32`.                                                                                      |
| 8   | Decision   | core setup step 4                             | `cloud-hook-repos`: left empty, since I'm not using cloud sessions on day one.                                                                                                  |
| 9   | Guess      | core setup step 4 vs runbook                  | Merged the two `enroll.json` shapes myself: drop `owner`, add `approval` and `owner_key_sha256`.                                                                                |
| 10  | Env        | container                                     | No systemd user manager; `loginctl enable-linger` fails. On a VPS this is one command, now documented.                                                                          |
| 11  | Env        | container                                     | GitHub release downloads for Beads and Dolt return 403 through the proxy.                                                                                                       |
| 12  | Guess      | core setup step 1                             | No asset names or checksums for `bd` and `dolt`. Built `bd` from the Go module proxy; module path is `github.com/steveyegge/beads`.                                             |
| 13  | Stuck      | Dolt v2.7.5                                   | Not available from the Go module proxy (tags don't match the `go/` module). Used a stub that prints the expected version.                                                       |
| 14  | Env        | `hub/prepare-core.sh`                         | `codeload.github.com` 403. Release preparation stopped after `npm ci`, 136 passing gateway tests and the installer refresh.                                                     |
| 15  | Guess      | runbook step 1, Go version                    | "Go 1.26.5+" required, but Go 1.24.7 fetched go1.27.3 via `GOTOOLCHAIN`. Floor may be stricter than needed. Untested.                                                           |
| 16  | Stuck      | `node hub/hub.js automation`                  | Can't start without a core workspace. Owner-key flow verified only by its spec.                                                                                                 |
| 17  | Decision   | Caddy (runbook step 4)                        | Install Caddy as root, open 443 and 10000 on the VPS firewall. Not in core setup's tools table.                                                                                 |
| 18  | Decision   | Caddy profile, `remote_ip`                    | Whether to restrict 10000. No VPN or LAN on my side, so left it public behind the owner key.                                                                                    |
| 19  | Assumes    | `scripts/install.sh`, `hub/public.js`, guides | Installer, enroll page, quickstart and client guide tell the owner to use Tailscale. Wrong for a proxy hub.                                                                     |
| 20  | Stuck      | `hub/channels.js`                             | Only `github` is known. `telegram` is rejected by name.                                                                                                                         |
| 21  | Credential | GitHub decision inbox                         | GitHub App (ID and private key), a private inbox repo, App installed with issues read/write, the GitHub mobile app. The only way to see decisions today.                        |
| 22  | Credential | Telegram (not in hub)                         | Bot token from BotFather, my numeric Telegram user ID, the chat ID. A dedicated bot, so `getUpdates` isn't shared. Would live in, say, `telegram.env`, mode 0600.               |
| 23  | Guess      | `Reading.link`                                | Still assumes a rereadable URL; a private bot chat has none.                                                                                                                    |
| 24  | Stuck      | runbook "Wake an agent"                       | Webhook POST of `{"label","ids"}`; not a Telegram call, and laptop agents have no URL.                                                                                          |
| 25  | Decision   | auto-deploy signers                           | GitHub web-flow key or my own SSH key with local merges. No solo default. Guessed my own key.                                                                                   |
| 26  | Credential | `gh` on the VPS                               | Needed only if `cloud-hook-repos` lists repos. Skipped with an empty file.                                                                                                      |
| 27  | Decision   | VPS size                                      | 1152 MiB slice plus a Go build in the deploy shell. Assumed 2 GiB; floor unmeasured.                                                                                            |
| 28  | Assumes    | runbook, decision records                     | hel, the Pro, the NAS, Better Stack, a private inbox repo. Core setup now flags these as the owner's estate. Skipped.                                                           |
| 29  | Assumes    | `docs/dispatch.md`                            | macOS launchd only; core setup now says so. Skipped.                                                                                                                            |
| 30  | Guess      | runbook step 1 "unpatched"                    | `prepare-core.sh` applies `core-memory-author.patch`. Minor drift.                                                                                                              |

### Credentials and accounts I would have needed

| What                                       | Why                                               | Where it would live                             |
| ------------------------------------------ | ------------------------------------------------- | ----------------------------------------------- |
| A domain or dynamic-DNS name, plus DNS     | Public name for Caddy's certificate and the hub   | DNS provider                                    |
| Owner key                                  | Sign in to `/admin` to approve machines           | Password manager; digest in `enroll.json`       |
| Gateway token                              | Gateway to core                                   | `gateway-token`, `core-tokens`                  |
| Dolt root password                         | Generated by deploy; only copy                    | `dolt-credentials` (back it up)                 |
| Commit-signing key (SSH or GPG)            | Auto-deploy runs only signed `main` commits       | `allowed-signers` or `deploy-gnupg/`            |
| GitHub App ID and private key, inbox repo  | The only decision channel today                   | `inbox-app.env`, `inbox-app.pem`                |
| Telegram bot token, owner user ID, chat ID | The channel I actually want (not supported yet)   | a new channel config, mode 0600                 |
| One enrollment per machine (laptop, VPS)   | `bdh` on each, including the VPS for gate answers | generated by each client, approved with the key |
