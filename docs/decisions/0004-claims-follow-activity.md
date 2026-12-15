# 0004 Claims follow activity, for any agent

Status: Accepted 2026-12-14 (hub-jsx3.14, hub-segw.13, hub-segw.25,
beads-hub#59, #79)

## Decision

- The heartbeat worker stops when the holder exits or its process tree shows no
  CPU time change for `BEADS_HUB_IDLE_SECONDS` (default two hours). The lease
  then expires and `bdh reclaim` returns the bead to the queue.
- Every executable follows the same rule. At renewal and at the idle deadline
  the worker compares CPU times by PID and start time, excluding itself and its
  descendants. A child appearing or disappearing changes the sample. Work
  between samples can go unseen, and other sessions sharing a server process can
  keep a claim alive.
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
