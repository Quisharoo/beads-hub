# 0001 Owner PRs merge and deploy themselves

Status: Accepted 2026-12-14 (owner, hub-segw.7, onemore#3210, beads-hub#61)

## Decision

- A ready PR authored by the owner's account merges itself once its repo's
  required checks pass: ops-sync on hel arms squash auto-merge. In repos Codex
  reviews, one required check is `codex-review`, which ops-sync posts on each
  PR's head: pending until the review finishes, failing while a Codex thread is
  unresolved. GitHub enforces it on every merge path. No person reviews or
  presses merge.
- A review carries over a rebase that leaves the PR's diff as reviewed. When the
  diff changes after a review, ops-sync comments `@codex review` once for that
  head, since Codex reviews by itself only when a PR opens (hub-15tj4).
- When Codex's review of the head (or its unchanged diff) finds nothing,
  ops-sync resolves the open Codex threads raised on earlier commits: Codex did
  not raise them again. A thread raised on the reviewed commit itself stays
  open. Dispatch workers fix findings but cannot resolve threads (2026-12-16).
- Only repos with at least one required check are armed. A repo without one
  fails the org standard check instead (hub-segw.23).
- beads-hub deploys itself from `main` every 5 minutes. A failed deploy files a
  bead with the log; a deploy deferred over an hour files one too.
- Unattended work runs headless through ops-dispatch (labels `dispatch`,
  `ci-review`, `github-actions`), highest priority first, two tries per bead, in
  the bead's `repo:` checkout. The [dispatcher](../dispatch.md) owns the claim.
  It hands waits to ops-sync, which returns verification to the queue. The merge
  closer handles only work explicitly marked complete at merge.
- A repo can list the paths whose changes need Codex in
  `.github/codex-review.json` (`{"paths": [glob, ...]}`, read from the base
  commit, matched case-insensitively). A PR touching none of them can pass
  `codex-review` without a new review if it has no open Codex findings. Changes
  to the list itself always need review. A missing, empty or invalid list, or an
  incomplete file comparison, also requires review. Beads-hub has no list.
- Exception: work dispatched from text outsiders can write (Sentry, Better
  Stack) opens a draft PR and an inbox task, so the owner reads it before it
  lands. Stuck-PR beads keep a PR's title and branch fenced in the description.

## Why

- Asking a person to merge or deploy turned every finished change into an
  interruption, and the merges were never judgement calls: the required checks
  decided.
- Evidence it works: hub-4wpm, hub-1pw2 and hub-segw.10 were dispatched and
  merged with nobody watching (onemore#3218, #3221, #3224); six more beads
  followed the same evening.

## Consequences

- The required checks and Codex's review are the only gates, so their strength
  is the system's quality. A judgement the pipeline asks for is read by code, or
  it gates nothing: beads-hub#96 merged with two open Codex P1s before ops-sync
  read the review (beads-hub#98). Weakening one is never a way to land
  something.
- A push to an armed PR after it merges is orphaned. Push the whole change
  before marking ready, or reopen as a new PR.
- Stacked PRs conflict after a squash merge; CI fails a stacked PR
  (hub-segw.12).

## Revisit if

- A merged change is reverted, or causes a bug bead within 7 days, more than
  once a week (measured weekly by hub-segw.22).
- A person had to step in on landing more than once a week.
- More than a quarter of Codex threads are resolved with no later commit on the
  PR: the review is noise, and resolving has become a ritual. Narrow the repo's
  review guidelines to P0/P1 rather than loosening the gate.

## History

- 2026-12-16: the repo, not ops-sync, owns which paths need Codex. onemore's
  rules said only sensitive changes, but every PR waited on `codex-review`.
- 2026-12-16: ops-sync asks Codex to re-review a changed diff and carries the
  review over diff-identical rebases, after three PRs sat green overnight
  waiting on a review nobody requested (hub-15tj4).

- 2026-12-14: replaced "agents review and land PRs" in the owner's agent
  instructions.
- 2026-12-14: Codex's verdict gates merging (beads-hub#98), after #96 merged
  with two open P1s; #98 itself merged with an open P1 because it gated only
  ops-sync's arming. It is now the required status `codex-review` (hub-rb6k4).
- 2026-12-15: dispatched PRs from Sentry and Better Stack beads open as drafts.
  A security review found a forged `fatal` Sentry event could brief an
  unattended worker whose PR then merged itself, guarded only by the model's
  judgement and Codex's review.
- 2026-12-16: a clean re-review resolves the Codex threads it did not raise
  again, after beads-hub#137 and #139 sat red with their P1s fixed.

## Independent review for dispatch (hub-3igp9)

The Pro posts a second required status, `claude-review`, for each open PR head
in `reviewed_repos`. It uses the same base path policy as Codex. A Codex author
exemption cannot exempt dispatch repairs on a bot's PR. Dispatch and Codex
branches, Codex authors and co-authors, and `chore: dispatch` commits (including
repairs on existing branches) need Claude when in scope. An incomplete commit
list also triggers review. Other heads receive an explicit exemption.

Claude reads the immutable comparison as text with tools disabled. A
`Claude <digest> PASS` status records a clean review on that SHA. The digest
covers the set of required base commits for PRs sharing it. A finding stays red
until the head or base changes. Missing diffs, binary patches and invalid
responses block and retry. The Pro needs no checkout of the proposed code.

### Activation

1. On the Pro, make the same operator-owned `watch.json` available at
   `~/.config/beads-hub/watch.json`. Check that the launch account can run
   authenticated `gh` and headless `claude`. Preview the selection with
   `python3 ops/sync.py --claude-review`.
2. Run `ops/install-launchd.sh claude-review` and use its printed load steps.
   The job runs from main every five minutes. Confirm a status on an open PR in
   each reviewed repo.
3. Add `claude-review` alongside `codex-review` to required checks on main in
   every reviewed repo. Until both are required, ops-sync refuses to arm new
   auto-merges there. Check already armed PRs during rollout.
4. Verify an in-scope dispatch head waits for Claude, then carries a PASS
   receipt at merge. Check a new push requires its own status.
