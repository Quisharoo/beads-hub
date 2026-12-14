# 0003 One worker, no budgets, no dashboards

Status: Accepted 2026-12-14 (owner, hub-segw.4, .18, .19)

## Decision

- ops-dispatch runs one agent at a time on one provider. No cost budgets, no
  parallel workers, no provider fallback.
- No status page, board UI or session manager. Progress is
  `bdh list --status in_progress`, `bdh status`, or asking the hub's MCP from
  the Claude app. Interactive sessions are closed by whoever opened them.

## Why

- Measured 2026-12-14: queue usually empty, 0 usage-limit hits in 74 runs; the
  subscriptions are flat-rate. Budgets teach agents to skip verification
  (manifesto principle 8).
- Every visibility tool proposed (a Rex session reaper, an admin in-progress
  page, a third-party beads UI) served curiosity, not a need, and each was
  either already native (`bdh`, Rex's Activity view) or a second owner of state
  the hub or Rex owns.
- The real cost of idle sessions was claims they held, fixed at the hub (0004).

## Revisit if

- Queue wait matters: a P1/P2 bead waits over an hour while someone needs its
  result. Then add a second worker before anything else.
- A provider's limit stops a run more than once a week: add fallback.
- The owner checks progress daily: something should reach the inbox instead.

## History

- 2026-12-14: queue wait passed an hour when ~20 README beads were queued
  overnight; nobody was waiting, so no change. Dispatch order changed from
  oldest-first to priority-then-oldest (onemore#3236) so P2 fixes don't sit
  behind P3 work.
