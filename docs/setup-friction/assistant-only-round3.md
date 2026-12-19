# Setup friction round 3: assistant-only user

Bead: hub-86nf8. Tested against `main` in a disposable container.

**Who I am.** Not a developer. I hand errands to chat assistants (Claude and
ChatGPT through custom connectors) and to a Telegram-only bot agent that has no
webhook. I want a handoff to wake the bot, and "done" messages on my phone.
Someone set up a small VPS for me, with a domain name and no Tailscale.

**Rules.** Only this repository and its docs. No real accounts, tokens or
machines. Fakes stood in for Telegram and for the chat apps.

## 1. Verdict

Nearly, for chat assistants plus phone notifications. Not yet for a Telegram bot
agent: nothing can wake it or let it claim work.

## How far I got

All of it ran on one container, by hand, because the container has no systemd
and blocks `codeload.github.com` (so `deploy.sh` could not finish):

- Downloaded Beads v1.4.0 and Dolt v2.7.5. Both SHA-256s matched
  `docs/core-setup.md`.
- Wrote `deploy.env`, tokens and an owner-key `enroll.json` with the core-setup
  commands, unchanged. `deploy.sh` ran the 176 gateway tests and then stopped at
  the core source download.
- Started Dolt, stock `bd serve` (standing in for the patched core) and the
  gateway myself, as an ordinary user, with the unit files' commands.
- Ran Caddy 2.10.2 with the runbook's profile and `local_certs`. Port 443 served
  the installer and `/mcp`; port 10000 answered only the approval paths.
- Enrolled the hub host with the Private CA install block: exit 75, approved on
  `/admin` with the owner key, rerun, `bdh health` showed `connected=true`,
  `read=ok`, `write=ok`.
- Played the Claude connector with curl: dynamic registration, "Request owner
  approval", code matched on `/admin`, consent **Allow**, token. Over MCP it
  created a task labelled `handoff-tgbot` and raised a decision gate.
- Pointed `api.telegram.org` at a local fake. `gate-alerts.js` sent the decision
  with one button per option. A fake press of the recommended button closed the
  gate with "Accepted the recommendation". `handoff-wake.js` sent a handoff
  notice. `activity-feed.js` sent "closed" when the assistant closed the task.
- `npm run setup` and `npm run all` pass.

## 2. What worked

- **Checksums.** The table in core-setup names each asset, its digest and where
  the digest comes from. Both matched first time.
- **Core-setup steps 2 to 4** are literal blocks. They worked when pasted.
- **The proxy front door.** The Caddy profile validated, and only approval paths
  answered on 10000. The private CA pin worked, and the installer refused to run
  without it.
- **The connector flow.** The connector's own page talks about the owner key and
  passkeys, not Tailscale. I never handled a secret on the assistant's side.
- **Gates over MCP.** The `gate` tool exists now. A bad reason came back with a
  clear fix ("Mark exactly one option recommended").
- **Telegram decisions.** Buttons, recommended first, a "None of these" button,
  and an "Answer received." reply. It needs no public address.
- **Done messages.** The activity feed sends to the same Telegram chat. Its
  first run sends no backlog.

## 3. What made it hard, worst first

1. **A Telegram bot agent cannot be woken.** A `channel` handoff target sends
   the notice to my chat, not to the bot. The bot needs a webhook URL, which my
   bot doesn't have. The hub's bot can't message my bot either, because Telegram
   bots never see other bots' messages, and the docs say not to share the hub's
   bot. So I forward every handoff myself. (`docs/beads-hub.md`, "Wake an agent
   for its handoffs")
2. **The bot can't claim or close work through the proxy.** Handoff wake expects
   the agent to use "its own `bdh` credentials". A bot with no terminal could
   use an `agent` key from `scripts/join.sh`. That key works on the private tool
   routes on loopback port 18133, but the proxy routes none of them: `/tools/*`
   on 443 gives 404, and port 10000 serves approval pages only. Unless the bot
   speaks MCP with OAuth, it has no way in. (`docs/beads-hub.md`, "Approval
   codes…" and "Without Tailscale")
3. **The chat-app steps still assume Tailscale.** "On the owner's device with
   Tailscale on" (ChatGPT and Claude, step 2), "the owner's Tailscale device"
   (Approval codes), and "Approve on a phone" is Tailscale-only. With a proxy
   you sign in at `:10000/admin` with the owner key. I guessed that from
   "Without Tailscale". (`docs/beads-hub.md`)
4. **Setting up chat apps is split across sections.** "ChatGPT and Claude" never
   mentions `redirect_uris`, `oauth-signing-key` or the restart. Those are under
   "Approval codes…", and the `oauth/` state directory is made only by deploy.
   Only ChatGPT's callback is given; I guessed Claude's. A private CA (fine for
   `bdh`) would block Claude's and ChatGPT's servers, and the docs don't say
   that chat apps need a publicly trusted certificate.
5. **The hub must not run as root.** `bd serve` refused its workspace as root
   ("BEADS_DIR points to unsafe location"). A VPS someone else set up often has
   only root. No page says to make a user. (`docs/core-setup.md`, What you need)
6. **Deploy finds a missing systemd late.** Core-setup says `deploy.sh` "exits
   on any other OS", but it checks only for Linux. Without a user systemd it
   runs all the tests and the build first. Here it stopped even earlier, on
   `codeload.github.com`. (`docs/core-setup.md`, What you need)
7. **The connector page mentions an alert that never arrives.** It says "open
   the Beads Hub alert", but no channel ever sends one for a pending approval. I
   only knew to open `/admin` because I'd read the docs. (connector sign-in
   page)
8. **Names nobody can read.** The approval page asks `Connect oauth-<hex>?`
   rather than naming Claude, and the done message reads `closed by oauth-<hex>`
   with no close reason. On my phone I can't tell which assistant did what.
   (`/admin`, activity feed)
9. **Small leftovers.** The `create` tool description uses the owner's project
   label as its example. With no channel configured, gate-alerts still logs that
   it "requires inbox-app.env and inbox-app.pem". Caddy run as root, rather than
   from the apt package, puts its CA in the system store unless you add
   `skip_install_trust`, so the pin proves nothing. `scripts/join.sh` has no
   private-CA option; core-setup already says so.

## 4. Log

| #   | Kind       | Where                                          | What                                                                                                      |
| --- | ---------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | Env        | `deploy.sh` → `hub/prepare-core.sh`            | `codeload.github.com` blocked here (403). Deploy stopped after 176 passing tests. Ran the units by hand.  |
| 2   | Env        | Container                                      | No user systemd. Started Dolt, `bd serve` and `hub.js automation` with the units' `ExecStart` lines.      |
| 3   | Stuck      | `bd serve` as root                             | "BEADS_DIR points to unsafe location". Moved everything to a non-root user. Not documented.               |
| 4   | Guess      | core-setup, What you need                      | "deploy.sh exits on any other OS": it checks Linux only, not a user systemd.                              |
| 5   | Env        | Caddy install                                  | No apt repo here. Used the GitHub release, checked against its SHA-512 list.                              |
| 6   | Guess      | Without Tailscale, `local_certs`               | Caddy as root trusted its own CA system-wide. Ran `caddy untrust` so the pin meant something.             |
| 7   | Stuck      | Gateway startup                                | With `redirect_uris` set, it fails until `~/.local/state/beads-hub/oauth` exists. Only deploy creates it. |
| 8   | Guess      | Approval codes…, `redirect_uris`               | Only ChatGPT's callback is listed. Guessed Claude's.                                                      |
| 9   | Credential | Chat apps                                      | A Claude or ChatGPT plan with custom connectors. Faked with curl.                                         |
| 10  | Assumes    | ChatGPT and Claude, step 2; Approve on a phone | "Owner's device with Tailscale on". With a proxy it's the owner key on `:10000/admin`.                    |
| 11  | Guess      | Connector sign-in page                         | "Open the Beads Hub alert": no alert is sent for pending approvals. Opened `/admin` myself.               |
| 12  | Guess      | `/admin` pending list                          | The connector shows as `oauth-<hex>`, not by its client name. Matched on the code alone.                  |
| 13  | Guess      | Chat apps with a private CA                    | Nothing says connectors need a publicly trusted certificate. A pinned private CA can't work for them.     |
| 14  | Env        | Client install                                 | This container's egress proxy needed its CA in `SSL_CERT_FILE` for GitHub downloads.                      |
| 15  | Guess      | Human gate alerts                              | Answers run through "this host's `bdh`", so the hub host must enroll itself. Inferred from that line.     |
| 16  | Credential | Telegram, step 1                               | A BotFather token for the hub's own bot. Faked with a local API.                                          |
| 17  | Stuck      | Wake an agent for its handoffs                 | A Telegram-only bot can't be woken: `channel` notifies the owner, `url` needs a webhook the bot lacks.    |
| 18  | Stuck      | Approval codes… with a proxy                   | An `agent` key works on loopback 18133 only. Through Caddy `/tools/*` is 404, so the bot can't claim.     |
| 19  | Guess      | `scripts/join.sh` with a private CA            | No CA option. Used `CURL_CA_BUNDLE` to get the agent code.                                                |
| 20  | Guess      | Activity feed message                          | `closed by oauth-<hex>` with no close reason. Can't tell which assistant finished.                        |
| 21  | Assumes    | MCP `create` tool description                  | The example label is the owner's own project.                                                             |
| 22  | Guess      | gate-alerts log without a channel              | Says it needs `inbox-app.env` and `inbox-app.pem`, though Telegram or Matrix would do.                    |

## 5. Since the earlier rounds

Compared with [the first assistant-only report](assistant-only.md) (and the
Telegram retest).

**Fixed:**

- **Decisions on a phone.** Telegram and Matrix channels now exist
  (`channels.json`). Verified with a fake Telegram: a button press resolves the
  gate. (Round 1 #14, #15)
- **Done notifications.** The activity feed posts claimed, blocked, closed and
  reopened changes, with Telegram as a target. Verified. (#13)
- **Chat assistants can raise decisions.** MCP has a `gate` tool. Verified.
  (#16)
- **Relabelling and handoff over MCP.** The `label` tool adds `handoff-<agent>`
  to an existing errand. (#11, partly)
- **No Tailscale needed.** The proxy front door with an owner key and passkeys
  works for a VPS. The connector page says to use the owner key. (#1)
- **Handoffs for agents without webhooks** now at least reach me, as a Telegram
  notice. (#12, partly)
- **Owner's own machines** are flagged in core-setup as optional extras. (#19,
  mostly)

**Still open:**

- No way to wake a Telegram or chat agent itself. The notice goes to me. (#12)
- No Telegram bot recipe, and agent keys can't be reached through the proxy.
  (#10)
- Only ChatGPT's callback is listed. Plan requirements aren't mentioned. (#4,
  #6)
- The chat-app steps still say "Tailscale" and mix the owner's config with the
  app user's steps. (#3, #7, #18)
- No MCP tool for `bdh conventions`. (#11)
- Every connector still needs the owner at `/admin` within ten minutes. Nothing
  alerts them that someone is waiting. (#7, now also log #11)
