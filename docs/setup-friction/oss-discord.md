# Setup friction: an open-source project run from Discord

Bead: hub-16mth. Read against branch `inbox-channels` (commit 73f54d5, the
decision inbox as a channel contract), in a disposable Linux cloud container.

**Who is setting up.** One of several maintainers of an open-source project. The
community lives on a public Discord. More than one maintainer may approve
things. Contributors' agents come and go. The worry: a stranger in the Discord
approving something.

**Ground rules for this run.** Only this repository and its docs. No real
external services, machines, accounts or tokens. Where one was needed it is
logged below with what and why, and the run carried on as if it existed.

## 1. What worked

- **The repository's own checks.** `npm run setup` and `npm run all` passed
  first time on Node 22.23: secret scan, lint, types, prettier, 166 hub tests
  and 139 ops tests. No hub, network service or credential was needed.
- **The stranger problem is solved where it matters most.** Since hub-r37x2, the
  core, not the channel, checks who answered a decision. A close by anyone else
  is undone and logged, and their comments are ignored. I confirmed this with a
  scratch script (not committed) that drives `syncInbox` with a Discord-shaped
  in-memory channel: a close by a non-owner left the gate open and logged
  `closed by bob, not the owner: reopened`. A drive-by "approve" in a public
  channel cannot resolve a gate.
- **Machine approval is also stranger-proof.** The approval page answers only on
  port 10000 over Tailscale Serve, to the exact `tailscale-user-login` in
  `enroll.json`, with a 12-character match code that expires in ten minutes.
  Nobody on Discord can reach it, even if a join link is posted publicly.
- **Per-client identity and revocation fit contributors who come and go.** Each
  machine makes its own key. Each claim and comment is attributed to it.
  `scripts/disconnect-machine.sh <name>` removes one without touching the
  others. Spaces (`hub/create-space.js`, `grant-space.sh`) could hold
  contributor work apart from maintainer work.
- **The channel contract is the right seam.** `hub/inbox-contract.js` is a
  short, readable spec of what a new channel must do: post once, never accept a
  non-owner, put the ask back in front of the owner, retire answered asks. A
  Discord channel would know what it has to pass before it is written.
- **The quickstart is honest.** Every prompt asks before changing anything,
  every step has an undo, and the README says plainly that the hub is built for
  one person.

## 2. What made it hard, worst first

1. **One owner, everywhere.** Every approval point names exactly one person:
   - `enroll.json` `owner` is one Tailscale login (`hub/enroll.js` compares it
     with `!==`).
   - `DecisionChannel.owner` is one string, and `syncInbox` compares
     `reading.by` with it. My scratch run with owner `alice` and a second
     maintainer `bob` closing the decision: nothing resolved, the issue
     reopened, and bob was logged as an intruder.
   - `BEADS_GITHUB_OWNER_ID` (public MCP) is one numeric account.
   - `auto_merge_author` in `watch.json` is one GitHub login, so decision 0001's
     self-merging PRs work for one maintainer only.

   With several maintainers I had to pick one to be "the owner" and route every
   decision and every machine approval through them. That person becomes a bus
   factor and a bottleneck, which is the opposite of why we have several
   maintainers. **Decision needed:** who is the owner? I guessed "whoever hosts
   the hub" and carried on.

2. **The only workaround weakens the protection I cared about.** A Discord
   adapter could report `@maintainers` as both `owner` and `by` for any member
   of the maintainer role. My scratch run confirmed the core then accepts it.
   But that moves the "who may answer" check out of the core and into the
   adapter, against the stated rule in decision 0002 ("the core, not the
   channel, checks"). The gate's notes would also say "Owner answered" with no
   record of which maintainer decided. Anyone given the role by a Discord
   moderator, or by a compromised moderator account, could approve. That is
   exactly the stranger risk, moved from "anyone in the server" to "anyone a
   moderator trusts". I stopped short of writing such an adapter.

3. **There is no Discord channel, and no guide to writing one.** GitHub is the
   only channel (`hub/inbox-github.js`). The contract also exists only on the
   `inbox-channels` branch; `main` still has GitHub wired directly into
   `hub/inbox.js`. A Discord channel needs a bot token, a guild and channel ID,
   message or button interactions, and a way to map a Discord user ID to the
   owner. None of that is described. **Credential needed:** a Discord bot token
   with send-message and read-message-history in one private channel, to post
   asks and read who pressed which button. Not created.

4. **The GitHub inbox assumes a private repo and an App that one person owns.**
   It needs a GitHub App (`INBOX_APP_ID`, a private key `inbox-app.pem`) with
   issues read and write on a private inbox repo, assigned to one person. For a
   project with an org, the docs do not say whether the inbox repo belongs to
   the org or to the owner, or who holds the App key. **Credentials needed:** a
   GitHub App and its private key, installed on a private repo. Not created. The
   accepted-recommendation text also says "inbox issue closed" even on a
   non-GitHub channel (`hub/inbox.js`, `accepted`).

5. **The hub host cannot be built here, and the docs assume one specific
   machine.** The runbook needs an always-on Linux host with Tailscale, the
   systemd user manager, Beads v1.4.0 and Dolt v2.7.5 binaries and Go 1.26.5+.
   In this container `systemctl --user` fails (`Failed to connect to bus`) and
   Tailscale is not installed, so I stopped at the checks. The decision records
   and runbook refer to `hel` and a second repo (`onemore`) as where things run
   and live. Decision 0005 says the loop is still moving out of `onemore`, and
   the ops directory ships macOS launchd plists for dispatch, so I could not
   tell which half runs on Linux and which on the maintainer's Mac.
   **Credentials needed:** a Tailscale account and an auth key for the hub node,
   and the Tailscale logins of anyone who approves. Not created.

6. **Contributors' machines need the tailnet or a public installer.** A
   contributor joining with `/join` needs the owner to approve over Tailscale,
   which is fine. But the public installer means a Funnel on port 443 and a
   public `/join` link. The docs do not say whether posting that link in a
   public Discord is safe. Reading `hub/enroll.js`, I believe it is (a request
   only queues; only the owner approves), but a sentence would save every
   community from working that out. The queue is also capped, so a public link
   could let strangers fill it and block real requests until links expire.

7. **No way to check what a contributor's agent may do before approving.** The
   approval page lists tools, but there is no "read-only contributor" preset,
   and the write policy applies to the work queue only. I would have to decide
   per contributor which tools to tick. **Decision needed:** may contributors'
   agents create and close work, or only read and comment? I guessed read, claim
   and comment.

8. **I could not use the bead.** `bdh` needs an enrolled machine, and this
   container has none. Progress on hub-16mth is recorded only in this file and
   its PR.

## 3. What this platform needed that the hub has no answer for

- **More than one approver.** A list of owners, or a quorum (any one of N, or
  two of N for risky asks), checked in the core and recorded by name on the
  bead. This is the one gap that decides whether the hub fits a project with
  several maintainers.
- **A Discord decision channel**, or a documented way to write one: which bot
  permissions, how to map Discord user IDs to approvers, and how buttons map to
  `choice`.
- **Approver identity that is not a chat role.** Roles in a community Discord
  are handed out by moderators. The hub needs approvers pinned by stable user ID
  in operator-owned config, not by role name, and the docs should say so.
- **Machine approval for more than one Tailscale login**, so any maintainer can
  approve a contributor's machine without borrowing one person's device.
- **Contributor-grade access**: a preset for short-lived contributor agents
  (read, claim, comment; no create or close), with expiry, so access goes when
  the contributor does.
- **Auto-merge for more than one author**, or a clear statement that decision
  0001 is for a single owner and other maintainers' PRs merge by hand.
- **Guidance on public join links** in a public community: safe or not, and what
  the request queue does under abuse.

## 4. Verdict

Not for this project, yet. The hub already guards against the thing I worried
about most: a stranger in the Discord cannot answer a decision or approve a
machine, and that check lives in tested core code rather than in a chat bot. But
it guards it by assuming there is exactly one person who may say yes, and that
assumption runs through machine approval, the decision inbox, public MCP and
auto-merge. With several maintainers, either one of us becomes the bottleneck,
or we bolt on a role-based Discord adapter that quietly moves the trust decision
into a chat role a moderator can hand out, which is the risk we started with.
The channel contract is a good seam, and if the core learned a named list of
approvers, I would build the Discord channel on it and keep using the hub.
