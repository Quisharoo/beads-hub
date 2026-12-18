# 0002 Decisions reach the owner only through the inbox

Status: Accepted 2026-12-14 (owner, beads-hub#69, onemore#3215)

## Decision

- Anything only the owner can decide or do is a human gate on its bead.
  `hub/inbox.js` sends each open gate to the owner through a decision channel.
  The inbox is that channel, whichever platform it runs on. The default, and the
  only one today, is GitHub (`hub/inbox-github.js`): one issue per open gate in
  the private `Quisharoo/inbox` repo, assigned to the owner, as the Quisharoo
  Agents app, so GitHub mobile pushes it.
- Only the owner answers. The core, not the channel, checks that whoever closed
  or replied is the owner's identity on that channel. Anyone else's close is
  undone and logged. Every channel passes the same contract tests
  (`hub/inbox-contract.js`) before it can reach the owner.
- Closing a decision without a comment accepts the recommendation. A comment, or
  a picked option on a channel that has buttons, is the answer. Either resolves
  the gate, appends the decision to the blocked beads and labels them
  `dispatch`, so work resumes with no further message.
- A task with metadata `inbox_follow_up=external` already has an owner, such as
  a release train. Record only the issue link and closure time for that task.
  Its owner reads the current answer before acting, including comments added
  after closure. The hub resolves the gate without dispatching a second worker
  for that task.
- Agents never ask the owner in chat about work that outlives the session.

## Why

- Questions in chat die with the session, and one per agent means the owner
  watches every pane. One queue, pushed to the phone, with a default answer,
  costs one tap.
- Closing with no comment matched what the owner did naturally on the first test
  issue.

## Consequences

- Each decision carries one recommendation. A task carries steps and a
  completion check. Closing a task queues an agent to verify the result.
- The app's private key lives only on hel (`~/.config/beads-hub/inbox-app.pem`,
  mode 600).

## Rejected

- A morning summary (inbox#5, closed: not until a decision is missed).
- Bridging Rex "waiting for you" sessions into the inbox (hub-segw.18): those
  were the owner's own conversations, and unattended work never runs in a pane.

## Revisit if

- A decision sat unseen for over a day, or the owner asks an agent "how's it
  going?" to learn something the inbox should have said.

## History

- 2026-12-18 (hub-r37x2, hub-vq4wo, hub-sfgdz) Answers count only from the
  owner. The inbox became a channel contract with GitHub as its first channel,
  so another platform can be added without a second decision on how decisions
  reach the owner.

- 2026-12-15 (hub-segw.26) Removed the phone alert fallback at the owner’s
  request. Missing inbox configuration now logs an error.
