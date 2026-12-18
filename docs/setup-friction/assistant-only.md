# Setup friction: an assistant-only user

Bead: hub-16mth. Read against the `inbox-channels` branch (the decision inbox as
a channel contract, GitHub its first channel).

**Who I am.** I have no terminal. I use chat assistants (the Claude app, ChatGPT
and a Telegram bot) and connect them to things through MCP connectors. I want my
assistants to hand errands to each other, and I want to hear back on WhatsApp or
iMessage, not GitHub.

**Rules of the exercise.** I used only this repository and its docs. I contacted
no external service, enrolled no machine and created no account or token. Where
I would have needed one, the log says what and why, and I carried on as if I had
it.

## Log

Every point where I got stuck, guessed, needed a credential or a decision, or
met a doc that assumed someone else's machines.

| #   | Where                                     | What happened                                                                                                                                                                                                                                                                                                                                                                                        | Kind                     |
| --- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| 1   | README, "Made for"                        | Running a hub needs "an always-on Linux computer and Tailscale" and "comfort with a terminal". I have neither. The other path is "a friend who runs a hub". From here on I pretend a friend runs it.                                                                                                                                                                                                 | Stuck → assumed a friend |
| 2   | README, "Get started"                     | Three doors. The first (join link → quickstart) needs "an agent that can run commands on a Mac or Linux machine", so not me. The second sends me to `beads-hub.md#chatgpt-and-claude`, which is the operator runbook.                                                                                                                                                                                | Guess (picked door 2)    |
| 3   | Runbook, "ChatGPT and Claude", first line | "Use approval codes on the installer listener. Allowlist the exact callback URI displayed by the connector." Both sentences are instructions to the hub owner, written into my steps. I could not tell which parts were mine.                                                                                                                                                                        | Guess                    |
| 4   | Same section, step 1                      | ChatGPT needs **developer mode** to add a custom app. Whether my plan has it is not something the hub can know, but the page does not say it is plan-dependent. Claude's custom connectors are likewise added from the web or desktop app and need a plan that allows them. I assumed both were available.                                                                                           | Decision (pay/plan)      |
| 5   | Same section, step 1                      | I need the hub's address. Assumed the friend sends `https://<host>/mcp`. Fine, but nobody tells me which of `/mcp`, `/household/mcp` or `/<space>/mcp` my errands belong in.                                                                                                                                                                                                                         | Needed from owner        |
| 6   | Runbook, "Approval codes…" (OAuth part)   | The connector only works if the owner has put my assistant's **exact** OAuth callback URL in `enroll.json`. The only example is ChatGPT's. There is no list for Claude (web, desktop) or for a Telegram bot. I cannot see that URL until the connector fails, and then I have to relay it to the friend and wait for a config edit and an automation restart.                                        | Needed from owner        |
| 7   | Same section, step 2                      | "Keep the connection tab open. On the owner's device with Tailscale on, open… `:10000/admin`." On a phone, the Claude and ChatGPT apps open OAuth in an in-app browser that can close if I switch apps to message my friend. The approval link lasts ten minutes. Two people, two devices, ten minutes. I assumed it worked first time.                                                              | Guess (timing)           |
| 8   | Same section, step 2                      | "Review the requested tools and approve only those needed." That is the owner's choice, but it decides what my assistant can do. Nothing tells either of us which tools an errand-runner needs.                                                                                                                                                                                                      | Decision (owner's)       |
| 9   | Same section, step 3                      | ChatGPT caches the tool list until **Refresh**. I will not know when the hub updates. Assumed I'd notice a broken tool and refresh.                                                                                                                                                                                                                                                                  | Guess                    |
| 10  | Telegram bot                              | No doc covers a bot. A bot that speaks MCP over OAuth would follow #6. One that takes a bearer key would use `scripts/join.sh app ./app.key`, which is a shell script; the key file then has to be pasted into the bot's settings, which the docs say never to do with keys in chat. I cannot run it. **Needs:** the friend to run `join.sh app` for me and hand the key to the bot's host directly. | Stuck → credential       |
| 11  | MCP tool list (`hub/tools.js`)            | My assistants get list, show, ready, create, update, claim, close, comment and dependency add/remove. `update` changes only title, description and priority, so an assistant cannot relabel an existing errand. There is no tool to read `bdh conventions`, though `create` refusals may demand labels and acceptance.                                                                               | Stuck (partial)          |
| 12  | Hand an errand to another assistant       | The only handoff in the docs is a `handoff-<agent>` label, set at creation, plus the hub POSTing to that agent's **HTTPS webhook** (`handoff-wake.json`). The Claude app and ChatGPT have no inbound webhook; a conversation can't be woken. A Telegram bot could have one, but only the owner can add it, in a file on the hub host. I assumed assistants poll `ready` when I next open them.       | Stuck                    |
| 13  | Hear back when an errand is done          | Nothing tells me. Closing a bead is silent unless the bead was a human gate. I have to ask an assistant "what got done?", which decision 0002's "Revisit if" names as a failure.                                                                                                                                                                                                                     | Stuck                    |
| 14  | Decision inbox (`docs/decisions/0002`)    | Decisions reach me only as GitHub issues, as a GitHub App, in a private repo, assigned to my GitHub login. I would need a GitHub account and the GitHub mobile app to get decisions at all. **Needs:** GitHub account; the friend's App installed on a repo I can see.                                                                                                                               | Credential               |
| 15  | Decision inbox, channels                  | The channel contract (`hub/inbox.js`, `hub/inbox-contract.js`) is the right shape for WhatsApp or iMessage: post, read who answered, reopen, retire, with buttons allowed. But GitHub is the only channel, and `gate-alerts.js` wires that one channel in code. Adding mine is a code change on the hub host.                                                                                        | Stuck                    |
| 16  | Raising a decision from a chat assistant  | Gates are created with `bdh gate create`. There is no MCP gate tool, so my chat assistants cannot ask me anything through the inbox. They can only ask in chat, which 0002 forbids for work that outlives the session.                                                                                                                                                                               | Stuck                    |
| 17  | Undo                                      | "Revoke the saved grant on the private admin page and disconnect the connector." The first half is the friend's. I can only remove the connector on my side.                                                                                                                                                                                                                                         | Needed from owner        |
| 18  | Docs vocabulary                           | Funnel, tailnet, loopback, listener, bearer, scopes, `enroll.json`, gateway, Dolt. None of these are things I can act on, and the chat-assistant section mixes them into my steps.                                                                                                                                                                                                                   | Friction                 |
| 19  | Other people's machines                   | The docs assume hel (the hub host), a Mac running launchd dispatch, a NAS, a "Pro", Better Stack, and the owner's private inbox repo. None are mine; the dispatch and weekly pages are about the owner's own fleet.                                                                                                                                                                                  | Assumption               |

What I could do in this container: read the docs and code, install dependencies,
and run the inbox and handoff-wake tests (7 of 7 pass). That proves the channel
contract and wake logic behave as documented. It does not get me, without a
terminal, any closer to a connected assistant.

## 1. What worked

- **The README is honest.** "Made for" tells me early that running a hub is not
  for me and that a friend's hub is the way in. I did not waste an evening.
- **Pairing by matching a 12-character code** needs no key handling on my side.
  For an OAuth connector I never touch a secret, which is the right model for
  someone without a terminal.
- **Per-grant tools and revocation.** The owner can give my assistant only
  `ready`, `create`, `claim`, `close` and `comment`, and take it back without
  touching anyone else.
- **Attribution.** Each assistant gets its own actor, so I can later see which
  assistant created or closed what. With three assistants that matters.
- **The MCP tools are enough for a basic loop.** One assistant can create an
  errand with acceptance criteria and a dependency; another can see it in
  `ready`, claim it and close it with a reason.
- **The channel contract.** The inbox core decides who answered and what it
  means; a channel only posts, reads, reopens and retires. "Only the owner
  answers" and "close means accept" are enforced once, for every channel. A
  WhatsApp or iMessage bridge would not have to re-earn those rules.

## 2. What made it hard (worst first)

1. **No way to hear back except GitHub.** Decisions come only as GitHub issues
   to a GitHub login (#14, #15). Finished errands don't notify anyone at all
   (#13). I asked for WhatsApp or iMessage; I would get neither, and I don't use
   GitHub.
2. **No handoff that reaches a chat assistant.** The wake mechanism is a webhook
   POST, and the Claude app and ChatGPT conversations have no webhook (#12). A
   handoff sits in `ready` until I happen to open the right app and ask. That is
   me relaying, which the hub exists to stop.
3. **Chat assistants can't raise a decision.** No MCP tool creates a human gate
   (#16), so the "one queue, one tap" promise covers coding agents, not mine.
4. **Every step needs the hub owner.** Callback allowlist, approval on a
   Tailscale device within ten minutes, tool selection, spaces, revocation,
   webhooks (#5–#8, #10, #17). Without a terminal I am fully dependent on a
   friend for setup, changes and recovery.
5. **The chat-assistant instructions are owner instructions.** One section mixes
   what I do with what the owner configures, in operator vocabulary (#3, #18).
   There's no "you, the person with the app" page.
6. **Undocumented per-platform details.** Callback URLs for Claude and Telegram,
   plan requirements for developer mode and custom connectors, and ChatGPT's
   tool cache (#4, #6, #9).
7. **The MCP tools lag the CLI.** No relabelling, no conventions (#11). An
   assistant can create an errand but can't later route it to another agent.

## 3. What my platform needed that the hub has no answer for

- **A WhatsApp or iMessage decision channel.** The contract exists; no channel
  does. WhatsApp would need the Business Platform (a Meta business account, a
  dedicated number, an access token, an inbound webhook, and approved message
  templates for anything sent outside a 24-hour reply window). Its reply buttons
  fit the contract's `choice`. iMessage has no official bot API at all; it would
  need a relay on an always-on Mac signed in to my Apple ID, which is the kind
  of machine I don't have.
- **Done notifications.** Something like "tell me when errands I or my
  assistants created are closed", through the same channel as decisions.
- **A wake path for assistants without webhooks.** Either the hub notifies me
  (on my phone channel) that assistant X has a handoff, so I open X, or a
  scheduled-task pattern in each assistant that polls
  `ready --label handoff-<me>`. Today neither is described.
- **Gate creation and labels over MCP**, so a chat assistant can hand off an
  existing errand and ask me a question through the inbox.
- **A Telegram bot recipe**: OAuth or key, how the bot's host receives the key
  without it passing through chat, and the bot's webhook as its handoff target.
- **A no-terminal owner path.** If my friend stops running the hub, there is no
  hosted or one-click option, so everything I set up stops.

Credentials and decisions I would have needed (none created):

| Need                                  | Why                                     | From       |
| ------------------------------------- | --------------------------------------- | ---------- |
| Hub address and which `/…/mcp` to use | To add the connector                    | Hub owner  |
| My assistants' callbacks allowlisted  | OAuth refuses otherwise                 | Hub owner  |
| Owner approval with matching code     | Nothing joins without it                | Hub owner  |
| ChatGPT plan with developer mode      | Custom apps need it                     | Me (money) |
| Claude plan with custom connectors    | Same                                    | Me (money) |
| App key for the Telegram bot          | If the bot can't do OAuth               | Hub owner  |
| GitHub account and inbox repo access  | Only way decisions reach me             | Me + owner |
| WhatsApp Business number, token, hook | A WhatsApp channel, if one were written | Me (money) |
| Always-on Mac on my Apple ID          | An iMessage relay, if one were written  | Me         |

## 4. Verdict

Not yet. With a friend running the hub, my assistants could share one errand
list with real dependencies and know who did what. That's more than any to-do
app gave me, and the pairing and grant model is safe for someone who never
touches a key. But the two things I came for are missing for my kind of
assistant. Handoffs only wake agents that have a webhook, which leaves out my
chat apps. And the only way back to me is a GitHub issue, which I'd never see. I
would be the relay between my own assistants again, checking each app by hand.
The channel contract shows the hub is built to grow a WhatsApp channel. Once
there's a phone channel that carries decisions and "done" messages, plus a way
to nudge an assistant that has no webhook, I'd try it again.
