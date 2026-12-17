# 0004 Claims follow activity, for any agent

Status: Accepted 2026-12-14 (hub-jsx3.14, hub-segw.13, hub-segw.25,
beads-hub#59, #79); CPU budget and worker upgrade 2026-12-15 (hub-eaas7)

## Decision

- The heartbeat worker stops when the holder exits or its process tree uses less
  than `BEADS_HUB_IDLE_CPU_SECONDS` of CPU (default 5) over
  `BEADS_HUB_IDLE_SECONDS` (default two hours). The lease then expires and
  `bdh reclaim` returns the bead to the queue.
- Every executable follows the same rule. At renewal and at the idle deadline
  the worker sums CPU used by PID and start time, excluding itself and its
  descendants. A child that started since the last sample counts its CPU; a
  child appearing or disappearing is not activity by itself (hub-k039v). Work
  between samples can go unseen, and other sessions sharing a server process can
  keep a claim alive.
- A running worker re-executes when its installed script changes, so new rules
  reach existing claims. Its idle window restarts.
- An agent can release its own claim with `bdh unclaim`.

## Why

- Idle planning sessions held claims for hours, so queued beads (hub-segw.11
  among them) looked queued but never moved, and a stuck PR conflicted a third
  time.
- Per-agent rules (Codex thread activity) left every other agent holding claims
  forever.
- Any CPU change was too sensitive (hub-eaas7). On 2026-12-15, idle Claude Code
  trees used about 0.01 CPU seconds a minute and kept 4 claims, 3 of them P1,
  for 17 hours. A working session used about 1.5 a minute. Workers started
  before hub-segw.25 also kept the old rule until their holder exited.
- Counting child churn as activity kept idle desktop Claude sessions alive
  (hub-k039v). On 2026-12-17 one used 0.01 CPU seconds a minute for 4.5 hours
  but started short-lived git children, and its 31-hour-old worker still renewed
  hub-b8rpq.

## Revisit if

- A live agent loses its claim mid-work more than once a week (idle threshold
  too short), or a dead session holds one over 2 hours.
