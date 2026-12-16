# Weekly delegation evidence

On the hub host, read `~/.local/state/beads-hub/weekly.jsonl` with
`tail -1 ~/.local/state/beads-hub/weekly.jsonl | jq`. Each line covers one
Monday through Sunday UTC. The first run records the latest week with seven full
days of follow-up. The daily 04:15 UTC timer catches up missing weeks after
downtime. To retry, run `systemctl --user start beads-hub-weekly.service`. A
failed query leaves that week unwritten.

The job uses the ops host's existing GitHub CLI access and reads the local hub
workspace. Only aggregates go into the private file.

- For each `pr_repos` entry in the ops config (`ops.json` or `watch.json`),
  count all merged PRs and those with no GitHub User review submitted by merge
  time. Bot reviews don't count. Missing reviewer identities are unknown unless
  a user review is also present.
- Within the latter cohort, count distinct PRs referenced by a default-branch
  revert commit or a bug created in the next seven days, and the union
  (`either`). Match a full merge SHA, PR URL or owner/repo#number in bug titles,
  descriptions or external references. Revert messages can also use local
  #numbers. Links indicate follow-up, not necessarily causation. Unlinked bugs
  and unmarked rollbacks are invisible.
- Intervention proxies have different units. `direct_user_merges` counts
  user-account merges without GitHub auto-merge metadata across all PRs.
  `shell_closes` counts distinct hub beads last closed that week by a shell
  caller. Agents share user accounts and scripts can run in shells. Neither
  proves human involvement. Bare legacy or service actors are unclassified.
- Median dispatch seconds runs from the earliest active dispatch label (from
  `policy.json`) to the first subsequent claim, for beads first claimed under
  those labels that week. Retries don't add samples. A null median means there
  were no samples. This measures queue wait to claim, including any manually
  picked work, and excludes execution time.
