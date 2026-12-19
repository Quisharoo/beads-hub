# Setup friction round 3: solo developer, Telegram, Caddy internal CA

Bead: hub-86nf8. Third run of the persona in
[solo-telegram.md](solo-telegram.md) and
[solo-telegram-retest.md](solo-telegram-retest.md), against `main` at 8fcc0fd. I
used only the README and `docs/`, and read the earlier rounds only after writing
the log below.

**Persona.** One developer with a laptop and a cheap Linux VPS, no Tailscale,
running Claude Code and Codex. They want decisions in Telegram with buttons, and
"done" pings there too. Caddy is the front door, using its internal CA.

**Ground rules.** A disposable container. No real service was contacted with a
credential, and no real machine, account or token was created. The VPS was a
local user, the laptop another local user, `hub.example.test` pointed at
loopback, and Telegram was a fake Bot API on a throwaway CA. The container has
no systemd and blocks `codeload.github.com`, so I ran `deploy.sh` unmodified
behind two small shims (see the log, Env rows).

## 1. Verdict

**Nearly.** It is ready for a solo Claude Code and Codex queue with Telegram
decisions behind a Caddy internal CA, once the docs say to run the hub as a
non-root user, to enroll the hub host's own `bdh`, and how a private-CA client
uses the join link.

## 2. What worked

Everything below ran for real, apart from the two Env shims.

- **Binaries.** Asset names, URLs and SHA-256s are in core setup. Both downloads
  matched, and Beads also matched its `checksums.txt`.
- **Core setup is one page I could follow.** Steps 2 to 4 have the proxy variant
  inline, with the owner-key `enroll.json`. The real `deploy.sh` ran `npm ci`,
  176 gateway tests, the core build (Go 1.24.7 fetched go1.27.3), workspace
  init, health checks and the installer checksum, then printed
  `Beads Hub release … active`.
- **Caddy with `local_certs`.** The runbook's profile worked as written. 443
  served `/install` and `/join`. On 10000 only `/admin*` and `/approve/*`
  answered, and `/tools/*` and `/mcp` returned 404. The root certificate was at
  the documented path, mode 0600, owned by the `caddy` user.
- **Private CA client.** The [Private CA](../client.md#private-ca) block pinned
  the root, the installer exited 75 with an approval line, and the second run
  printed `connected=true read=ok write=ok`. Other GitHub downloads still used
  the system store.
- **Owner-key approval.** I signed in on `/admin/login` with the key. The
  approval page showed the 12-character code and the work scopes, with no delete
  or sweep.
- **The first-task loop from the quickstart.** `bdh setup` added `AGENTS.md` and
  the `.claude/` and `.codex/` hooks. Create, ready, claim and close all worked.
- **Telegram decisions, end to end.** I set up `telegram.env` and
  `channels.json` as documented, and an agent ran `bdh gate create`. gate-alerts
  posted the decision with buttons: the recommended option first, then "None of
  these". A press from the approver id was acknowledged with
  `answerCallbackQuery`. The keyboard was cleared, "Answer received." was
  posted, and the bead got the note "Accepted the recommendation: Small".
- **"Done" pings.** `activity-feed.json` with `{"channel": "telegram"}` seeded
  silently, then sent `hub-… closed by laptop/claude/…: <title>`.
  `handoff-wake.json` with a channel target sent the handoff notice for a
  `handoff-codex` bead, so the laptop agents need no webhook.
- **No Tailscale on the client.** The installer named only
  `hub.example.test:10000` for approval.
- `npm run setup && npm run all` passed: 218 Node tests and 139 Python tests.

## 3. What made it hard, worst first

1. **Running the hub as root fails late, and no page warns.** Core setup, "What
   you need" and step 1. A fresh VPS usually gives you root. Deploy prepared the
   release, built the core and initialised the workspace, then the core exited
   with
   `BEADS_DIR points to unsafe location: /root/.local/state/beads-hub/workspace/.beads`.
   Upstream Beads accepts workspaces only under `/home/`, `/Users/`,
   `/var/home/` or a `/var/lib/<service>` home. I started again as a normal
   user. Deploy doesn't check this up front.
2. **Telegram answers need a `bdh` on the hub host, and only the runbook hints
   at it.** Core setup step 7 and the runbook's
   [Telegram](../beads-hub.md#telegram) section. Before I enrolled the VPS's own
   `bdh`, a button press got "Answer received." in Telegram, but the gate stayed
   open. gate-alerts then crashed with a raw `spawn bdh ENOENT` stack. The
   answer was kept and applied once I enrolled the host. "Without Tailscale"
   step 5 says to approve "the hub host's own machine from `/join`". It doesn't
   say why, and on a private CA the host also needs `BEADS_HUB_CA`. Core setup
   enrolls only one client.
3. **A private-CA hub breaks the quickstart and the join link.**
   [Quickstart](../quickstart.md) step 1 and `/join`. The quickstart tells the
   agent to fetch `https://<hub>/join`, which fails with curl error 60. The page
   it serves has the public-cert block with no `BEADS_HUB_CA`, and the
   quickstart never mentions a private CA. The client guide's Private CA section
   works if you find it. The runbook admits the gap ("Not covered yet: a private
   CA for cloud containers and `scripts/join.sh` …").
4. **Agents can't learn how to raise a gate from a default hub.** The syntax
   (`bdh gate create --type=human --blocks <id> --reason '<JSON>'`) and the JSON
   shapes appear only in `hub/conventions.md.example`. A new hub answers
   `bdh conventions` with "This hub publishes no conventions". Core setup step 8
   doesn't suggest copying the example. The validation rules (one sentence, no
   bead IDs in the headline, exactly one recommended option) are in
   `hub/human-gate.js` alone.
5. **The internal CA needs details the docs leave out.** Runbook, "Without
   Tailscale", private CA paragraph.
   - Caddy tries to add its root to the system trust store at start
     (`failed to install root certificate` as the `caddy` user; as root it would
     succeed). The docs say never to use the system store, but they don't
     mention `skip_install_trust`.
   - Core setup says "Caddy run as root". The runbook's path assumes the apt
     package, which runs as `caddy` with a bind capability.
   - Core setup still asks for "a public DNS name". With `local_certs`, a name
     the clients can resolve is enough.
6. **With `telegram.env` but no `channels.json`, the log names only GitHub.**
   gate-alerts prints "Decision inbox requires inbox-app.env and inbox-app.pem"
   and sends nothing. Step 4 of the Telegram section does say to list the
   channel, but the message points the wrong way.
7. **Some Tailscale wording is left.** The quickstart says "If you are the
   owner, open the link on your Tailscale device". In the runbook, "Approval
   codes for people, agents and apps" says the owner's Tailscale device, and
   "Approve on a phone" covers Tailscale only. The installer itself is fixed.
8. **Small rough edges.**
   - The Telegram text shows literal backticks (`` Waiting work: `hub-…` ``),
     because no `parse_mode` is set.
   - `bdh gate create` prints "Resolve with: bd gate resolve …", which uses the
     plain `bd` name.
   - On a fresh user with no git identity, deploy warns "failed to commit beads
     files: exit status 128" without saying it is harmless.
9. **Still open from earlier rounds.**
   - Auto-deploy signers have no default for a solo developer.
   - The RAM floor is unmeasured.
   - The "Go 1.26.5+" floor is stricter than needed: 1.24.7 worked again.
   - Dispatch is macOS-only.
   - Machine approval is a web page, not a Telegram message.

## 4. Log

| #   | Kind       | Where                                 | What                                                                                                                                  |
| --- | ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Credential | core setup step 4 (proxy)             | Owner key: 32 random bytes for the password manager. The hub keeps only its digest. I used a throwaway key.                           |
| 2   | Credential | core setup step 3                     | Gateway token in `gateway-token` and `core-tokens`, generated locally.                                                                |
| 3   | Guess      | `deploy.env` `BEADS_RELEASE_ORIGIN`   | My fork or upstream? I used the checkout's origin.                                                                                    |
| 4   | Env        | `hub/prepare-core.sh`                 | `codeload.github.com` returned 403 here. `git archive --prefix=beads-<sha>/ <sha> \| gzip -n` matched the pin. Served by a curl shim. |
| 5   | Env        | `deploy.sh` activation                | No systemd. A stand-in `systemctl` ran each unit's `ExecStart`, and deploy.sh ran unmodified.                                         |
| 6   | Stuck      | core setup, "What you need"           | Deploy as root: the core refused the `/root` workspace as an unsafe location. Redid everything as a user under `/home`.               |
| 7   | Guess      | runbook step 1, Go floor              | Go 1.24.7 built the release by fetching go1.27.3. The 1.26.5 floor looks too strict.                                                  |
| 8   | Env        | deploy output                         | "failed to commit beads files: exit status 128" on a user with no git identity. Harmless.                                             |
| 9   | Guess      | core setup front-door table           | "Public DNS name" for an internal CA? Used `hub.example.test` in `/etc/hosts`.                                                        |
| 10  | Guess      | core setup "Caddy run as root" vs apt | Ran Caddy as the `caddy` user with a bind capability, to match the runbook's root path.                                               |
| 11  | Stuck      | Caddy `local_certs`                   | Caddy tried to install its root into the system store. `skip_install_trust` isn't mentioned.                                          |
| 12  | Assumes    | quickstart step 1, `/join`            | The join link and its block assume a publicly trusted certificate. curl error 60 on a private CA.                                     |
| 13  | Credential | client guide, Private CA              | Root certificate and SHA-256 from the owner, out of band. Copied by hand in this test.                                                |
| 14  | Assumes    | quickstart "1. Connect"               | "open the link on your Tailscale device".                                                                                             |
| 15  | Guess      | raising a gate                        | Found `bdh gate create` and the JSON shape only in `hub/conventions.md.example`. Default `bdh conventions` is empty.                  |
| 16  | Credential | runbook Telegram step 1–3             | BotFather bot token, numeric user id as chat id. Used a fake token and the placeholder id `111111111`.                                |
| 17  | Env        | Telegram API                          | Fake Bot API at `api.telegram.org` on loopback with a throwaway CA (`NODE_EXTRA_CA_CERTS`). The base URL is fixed in code.            |
| 18  | Stuck      | gate-alerts, no hub-host `bdh`        | "Answer received." in Telegram, gate still open, `spawn bdh ENOENT` stack trace.                                                      |
| 19  | Guess      | runbook "Without Tailscale" step 5    | Enrolled the VPS's own `bdh` (with `BEADS_HUB_CA`). After that the stored answer resolved the gate.                                   |
| 20  | Guess      | gate-alerts with no `channels.json`   | The log names only GitHub's files, while `telegram.env` is present.                                                                   |
| 21  | Assumes    | runbook "Approve on a phone"          | Tailscale device only. With a proxy, the owner bookmarks `/admin` in any browser.                                                     |
| 22  | Credential | auto-deploy signers                   | GitHub's web-flow key or my own SSH key. Still no solo default. Not configured.                                                       |
| 23  | Assumes    | `docs/dispatch.md`                    | macOS launchd only. Agents claim work by hand.                                                                                        |

## 5. Since the earlier rounds

**Fixed**

- **Core setup now covers the proxy front door** (round 2, item 1). It has the
  front-door table, proxy steps inline, and Caddy and a DNS name in the
  checklist.
- **There is a Telegram decision channel** (rounds 1 and 2, item 2). It has
  buttons, replies, `answerCallbackQuery`, durable state and a
  `telegram:<chat>/<message>` link. I verified it end to end against a fake API.
- **Handoff wake can post to Telegram** (round 2, item 5). No agent webhook is
  needed.
- **"Done" pings through Telegram** via the activity feed. This is new since
  round 2.
- **Private CA support** (round 2 said a public certificate was required). It is
  documented, and the installer and `bdh` work with it.
- **Binary asset names and checksums** (round 2, item 6). Both matched.
- **Installer approval wording** in proxy mode no longer says Tailscale (round
  2, item 4).
- **The "unpatched" drift** in runbook step 1 is fixed: it now says "with one
  patch".

**Still open**

- New: running as root fails, and nothing says to use a home under `/home`.
- Partly known: the hub host's own `bdh` is needed for gate answers. It is
  half-documented, and failing without it is silent in Telegram.
- New: the quickstart and `/join` don't cover a private CA. The runbook already
  lists this as not covered.
- New: the gate syntax is only in the conventions example.
- New: Caddy's trust-store install and the Caddy-as-root wording.
- Tailscale wording is left in the quickstart and two runbook sections.
- From earlier rounds: auto-deploy signers have no solo default, the RAM floor
  is unmeasured, the Go floor is overstated, dispatch is macOS-only, and machine
  approval stays a web page rather than a Telegram message.
