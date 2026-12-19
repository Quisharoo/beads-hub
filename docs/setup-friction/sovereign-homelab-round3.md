# Setup friction: sovereign homelab, round 3

Bead: hub-86nf8. Docs read from `main` at 8fcc0fd. Earlier rounds:
[sovereign-homelab.md](sovereign-homelab.md) and
[sovereign-homelab-retest.md](sovereign-homelab-retest.md), read only after this
log was written.

**Who:** a privacy-focused homelabber. Self-hosted only, no Tailscale, no GitHub
for decisions, no third-party SaaS. A self-hosted Matrix homeserver with an
unencrypted bot room, a private CA with `.lan` names, and passkey sign-in for
the admin page.

**Method:** a disposable x86-64 Ubuntu 24.04 container (Node 22.23, Go 1.24.7,
no systemd) stood in for the hub. The hub ran as a throwaway non-root user and
the client as another. Names were placeholders: `hub.example.lan` and
`matrix.example.lan`, mapped to loopback. No real accounts, tokens or machines.
Release preparation was replayed exactly as `hub/deploy.sh` does it. Dolt, the
core and the gateway were then started from their unit `ExecStart` lines, and
deploy's own health probes were run against them. Caddy 2.6.2 from Ubuntu's
repository ran the runbook profile with `local_certs`. The owner flow ran in
Chromium with a virtual WebAuthn authenticator. A small fake Matrix
Client-Server API stood in for the homeserver, on HTTPS from a second throwaway
CA.

## 1. Verdict

Nearly: the core hub, private-CA clients, passkey admin and Matrix decisions all
work end to end with no Tailscale and no GitHub account. It is not yet ready for
a private-CA Matrix homeserver (the trust setting is undocumented) or an offline
LAN.

## 2. What worked

- **Binaries.** Both Linux amd64 digests in
  [core setup](../core-setup.md#binaries-and-checksums) matched the downloads.
  Beads also matched its upstream `checksums.txt`.
- **Release preparation.** The gateway suite passed (176), the installer hash
  was pinned, and the core built from the pinned source. `git archive` plus
  `gzip -n` reproduced the pinned source SHA-256 byte for byte.
- **Core setup steps 2 to 4 for a proxy hub**: `deploy.env`, tokens, owner-key
  `enroll.json`. Every deploy probe passed: core `ready`, `/tools/ready` 401,
  `/install` parses, `/install/v2` matches `installer.sha256`, and
  `/v0/beads/context` 401.
- **Private CA front door.** The runbook's Caddy profile with `local_certs`
  served the installer on 443 and only the owner paths on 10000. `/tools` and
  `/mcp` gave 404. The root path and its pin were where the runbook says.
- **Client install with a pinned CA** ([Private CA](../client.md#private-ca)).
  The block checked the pin, exited 75 with an approval line, and gave exit 0
  after approval. `bdh health` showed
  `connected=true read=ok write=ok metrics=off`.
- **Passkeys.** Owner-key sign-in, then **Passkeys**, then add. A fresh browser
  session signed in with the passkey alone. A passkey-only session is refused
  passkey management, as documented.
- **Quickstart steps 3 and 4**: `bdh setup`, then create, ready, claim and
  close, all attributed to the enrolled machine.
- **Matrix decisions** ([Matrix](../beads-hub.md#matrix)). The decision arrived
  numbered, with the recommended option first. A reply from someone not in
  `MATRIX_APPROVERS` was ignored. The owner's "2" closed the gate with the
  non-recommended choice and unblocked the task. The bot acknowledged in the
  room.
- **Notifications.** The activity feed and handoff wake, both with
  `"channel": "matrix"`, posted to the room.
- **Revocation.** `scripts/disconnect-machine.sh` on the hub cut the client off
  at once (`connected=false`).

## 3. What made it hard, worst first

1. **A Matrix homeserver on the private CA can't be reached.** `gate-alerts`
   uses Node's `fetch` with the system trust store and died with
   `TypeError: fetch failed … unable to verify the first certificate`, a raw
   stack trace that never names Matrix. `NODE_EXTRA_CA_CERTS` fixed it, but that
   is my guess. `deploy.env` (the unit's `EnvironmentFile`) rejects unknown
   keys, and no doc says how to give the timers a CA. A homelab that uses one CA
   for everything hits this first. See [Matrix](../beads-hub.md#matrix) and
   `hub/inbox-matrix.js`.
2. **The "self-hosted" docs still describe decisions as GitHub only.** README
   "What you get" says the inbox "opens one GitHub issue per decision". Core
   setup's Optional extras says the same, and its Outbound calls table lists
   GitHub and Telegram but no Matrix homeserver row. The Matrix section exists,
   and I found it by grepping. See [README](../../README.md) and
   [core setup, Outbound calls](../core-setup.md#outbound-calls).
3. **The core refuses to run from `/root`.** `bd serve` exited with
   `BEADS_DIR points to unsafe location` because Beads blocks `/root`. The docs
   never say to use a non-root service user. Many homelab boxes run as root. See
   [core setup, What you need](../core-setup.md#what-you-need).
4. **Outbound dependencies at release and install time**, with no mirror
   setting: codeload.github.com, the Go toolchain and modules,
   registry.npmjs.org, and every client's `bd` from GitHub release assets. The
   table states this honestly. An egress-filtered LAN still needs shims. See
   [Outbound calls](../core-setup.md#outbound-calls).
5. **How an agent asks the owner is not in the user docs.**
   `bdh gate create --type=human --blocks <id> --reason '<JSON>'` and its JSON
   shapes appear only in `hub/conventions.md.example`. The quickstart and the
   client guide never mention gates. Without copying that file to
   `conventions.md`, agents can't discover them.
6. **Caddy's internal CA reaches for the hub's system trust store.** With
   `local_certs`, Caddy tries `sudo` to install its root and logs an error. The
   runbook says clients never need the CA in their store, but says nothing for
   the hub host. A `skip_install_trust` line would avoid both the surprise and
   the error. See [Without Tailscale](../beads-hub.md#without-tailscale).
7. **Passkeys and `.lan` are off the core path.** Core setup step 6 sends proxy
   users to the runbook, where passkeys are step 6, "optional, recommended".
   Core setup and the runbook still say the proxy needs "a public DNS name". A
   private-CA `.lan` name works, but you learn that only from the Private CA
   paragraph below it. Neither says that clients need LAN DNS for the name.
8. **Running stock `bd version` by hand phones home.** Step 1 says to verify the
   binaries. `bd version` contacted the Beads metrics host before deploy's
   `bd metrics off` had run. Dolt's version check fired as well. The Dolt case
   is documented; the Beads one is not.

## 4. Log

| #   | Kind       | Where                                         | What                                                                                                                       |
| --- | ---------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | Env        | Core setup, What you need                     | No systemd user manager here. Units were replayed by hand from `ExecStart`; deploy's probes were run manually.             |
| 2   | Env        | Core setup, What you need                     | Go 1.24.7 here. `GOTOOLCHAIN=go1.27.3` downloaded the right toolchain unprompted.                                          |
| 3   | Assumes    | Core setup, Binaries and checksums            | `bd version` by hand tried to reach the Beads metrics host before any `bd metrics off`. Undocumented for Beads.            |
| 4   | Env        | `hub/prepare-core.sh`                         | codeload.github.com blocked. `git archive \| gzip -n` matched the pinned digest; served through a `curl` shim.             |
| 5   | Credential | Core setup step 4                             | Owner key generated locally (throwaway). No external credential.                                                           |
| 6   | Stuck      | Core setup, What you need                     | `bd serve` refused `/root` ("unsafe location"). Redid everything as a non-root user. Docs never name a service user.       |
| 7   | Env        | Without Tailscale, Caddy                      | Without systemd, Caddy as the `caddy` user couldn't bind 443. Granted `cap_net_bind_service` by hand.                      |
| 8   | Guess      | Without Tailscale, private CA                 | `local_certs` tried `sudo` to add its root to the hub's system store and logged an error. Docs are silent for the hub.     |
| 9   | Guess      | Core setup, Choose a front door               | The table says "a public DNS name". I used `hub.example.lan` with the private CA, which worked.                            |
| 10  | Env        | Client guide, Private CA                      | Container HTTPS proxy: needed `NO_PROXY=hub.example.lan`. A home LAN wouldn't.                                             |
| 11  | Credential | Client guide, Private CA                      | CA file and pin handed over "through a channel you already trust". Simulated by a local copy.                              |
| 12  | Env        | Passkeys                                      | Chromium in the container needed the test root in its NSS store and no proxy env. A virtual authenticator stood in.        |
| 13  | Assumes    | Without Tailscale step 5                      | Gate answers need the hub host's own `bdh`, so the hub host enrolls too. Stated here only, not in Matrix or gate sections. |
| 14  | Guess      | Quickstart, client guide                      | Gate syntax found only in `hub/conventions.md.example`. Copied it to `conventions.md`.                                     |
| 15  | Credential | Matrix step 1                                 | Needs a bot account access token on your homeserver. Faked.                                                                |
| 16  | Stuck      | Matrix, `hub/inbox-matrix.js`                 | Private-CA homeserver: `fetch failed … unable to verify the first certificate`, raw stack, Matrix not named.               |
| 17  | Guess      | Matrix                                        | `NODE_EXTRA_CA_CERTS` on the job fixed it. `deploy.env` rejects unknown keys, so a unit drop-in is the only place.         |
| 18  | Assumes    | README, Core setup Optional extras / Outbound | Decision inbox described as GitHub issues only; no Matrix homeserver row in Outbound calls.                                |
| 19  | Assumes    | Client install                                | Every client downloads `bd` from GitHub release assets; no hub-served or mirror option.                                    |
| 20  | Env        | Backups, timers                               | Not run here (no systemd). The retest ran `backup.sh` by hand.                                                             |

## 5. Since the earlier rounds

**Fixed:**

- Core setup now documents the proxy front door (Choose a front door, per-step
  **Tailscale** / **Proxy** notes, owner-key `enroll.json`). The retest's worst
  item is gone.
- `deploy.sh` runs `bd init` through `dolt-root.sh with-password`. The
  first-deploy `Access denied` risk is gone; the by-hand replay passed.
- Hub-host telemetry: deploy runs `bd metrics off` and disables Dolt metrics and
  its version check. The outbound table names both hosts.
- A private CA is supported: `BEADS_HUB_CA` and `BEADS_HUB_CA_SHA256`, a pinned
  `ca.pem` used only for hub requests, and the Caddy `local_certs` root path.
- A Matrix decision channel exists, works with replies and threads, and has an
  approver allowlist. Matrix also carries handoff and activity notices.
- Dolt amd64 digest is pinned, and an arm64 digest is listed.
- The installer banner no longer says "on Tailscale". The README "Made for"
  names the reverse proxy. "Canonical GitHub remote" and "unpatched" are gone.
- New since the retest: passkey sign-in for `/admin`, with the owner key kept
  for recovery.

**Still open:**

- Outbound dependencies with no mirror setting (codeload, Go proxy, npm, client
  `bd` from GitHub).
- arm64 hub and minimum RAM are unverified (stated honestly).
- No private CA for cloud containers or `scripts/join.sh` (runbook says "not
  covered yet").

**New this round:**

- A private-CA Matrix homeserver needs an undocumented `NODE_EXTRA_CA_CERTS`,
  and the failure doesn't name Matrix (log 16, 17).
- The README and core setup still present decisions as GitHub-only (log 18).
- Root user refused by the core, with no service-user guidance (log 6).
- The gate command is only in the conventions example (log 14).
- Caddy `local_certs` tries to install trust on the hub (log 8).
