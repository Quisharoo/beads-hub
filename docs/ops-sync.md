# ops-sync

`ops/sync.py` turns operational evidence into beads and arms auto-merge. It runs
on the hub host from `beads-hub-ops-sync.timer` (every 10 minutes,
`Persistent=true`), from the deployed release, so a change is live only after a
signed autodeploy. A dry run is the default; `--apply` writes beads.

What it watches is operator configuration in `~/.config/beads-hub/ops.json` (see
`ops/ops.json.example`, which is also the test fixture). Without it the job
exits 0 and names the file.

- **Sentry** (`sentry.org`, `sentry.project`, `sentry.searches`): new P1 bugs
  for recent unresolved errors affecting at least three users, and fatal issues.
  New fatal issues get `dispatch`. Bead titles come from typed fields; the
  reported title and culprit are quoted as data in the description.
- **Better Stack**: monitors, heartbeats and incidents. Only monitor and
  heartbeat names (operator configuration) become titles.
- **GitHub workflows** (`workflow_repo`, `workflows`, `workflow_modes` for
  workflows that share one file and differ by run title): failed jobs on main
  become `github-actions` beads and close when the job passes.
- **TestFlight**: the latest successful `testflight` run's release manifest is
  checked against App Store Connect.
- **Stuck PRs and late pushes** (`pr_repos`): one `github-pr` bead per stuck PR
  or per branch pushed after merge. Hub clones in `~/code` are used for late
  pushes.
- **Auto-merge**: open PRs by `auto_merge_author` get squash auto-merge; GitHub
  merges once required checks pass.

Credentials stay on the host: `~/.sentryclirc`, `~/.config/betterstack/token`,
`gh` and `asc` logins, and `bdh`. A host-local drop-in
(`beads-hub-ops-sync.service.d/attribution.conf`) sets `BEADS_CALLER`. Logs:
`journalctl --user -u beads-hub-ops-sync.service`.
