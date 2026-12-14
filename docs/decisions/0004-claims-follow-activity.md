# 0004 Claims follow activity, for any agent

Status: Accepted 2026-12-14 (hub-jsx3.14, hub-segw.13, beads-hub#59, #79); the
any-agent idle rule is not built yet (hub-segw.25)

## Decision

- A claim lives as long as its holder heartbeats. The heartbeat should stop when
  the claiming process goes idle, judged the same way for every agent (Codex,
  Claude, Gemini, Cursor, opencode, pi, anything), so the claim lapses and
  `bdh reclaim` returns the bead to the queue. Today only Codex has an idle rule
  (thread activity).
- An agent can release its own claim with `bdh unclaim`.

## Why

- Idle planning sessions held claims for hours, so queued beads (hub-segw.11
  among them) looked queued but never moved, and a stuck PR conflicted a third
  time.
- Per-agent rules (Codex thread activity) left every other agent holding claims
  forever.

## Revisit if

- A live agent loses its claim mid-work more than once a week (idle threshold
  too short), or a dead session holds one over 2 hours.
