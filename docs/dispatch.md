# Dispatch on macOS

The hub owns the queue. The operator supplies a local
`~/.config/beads-hub/dispatch.json` with a default repository, an argument array
that reads just the gateway policy's dispatch labels, and optional CI workflows
safe to run on main without inputs. For example:

```json
{
  "workflow_repo": "example-owner/app",
  "read_labels": ["jq", "-c", ".dispatch_labels", "/path/to/policy.json"],
  "ci": { "example-owner/app": "check.yml" }
}
```

Install `ops/run-latest.sh` as `~/.local/bin/beads-run-latest` and run
`ops/install-dispatch.sh` in the permanent checkout. Switch launchd only when
the previous job is idle. The launcher fetches the dispatcher from hub main.
Install `scripts/beads-close-merged` on one timer host. The synced repositories
in the hub's ops.json must include repositories that use CI or verification
waits.

The supervisor holds a process lock, claims the current revision, fetches the
remote default branch and uses a separate worktree for each task. The worker can
edit and test locally. Its network is disabled. The supervisor handles the
reported paths, PR, workflow, gate and Beads operations. A host action becomes a
linked recovery task. Approval stays in the decision inbox.

- Only explicit merge-only reports use metadata.pr. The closer checks all linked
  PRs and skips blocked or assigned work.
- verify_pr and dispatch_run suppress dispatch until ops-sync sees the PR settle
  or the run complete. A closed unmerged PR goes back for repair.
- Attempts survive restarts. Two unsuccessful attempts or an explicit blocker
  produce a linked ops task and the needs-recovery label. Inspect the preserved
  changes and logs before resuming. After resolving the blocker, clear recovery
  and dispatch_attempts with bdh update --unset-metadata, remove needs-recovery
  and close the recovery task. Do not retry an uncertain remote write blindly.

Use `npm run test:ops` on the Mac to exercise the installed sandbox. Dispatch
timings and individual logs live under `~/Library/Logs/ops-dispatch`.
