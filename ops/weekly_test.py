from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import weekly

START = weekly.timestamp("2026-12-07T00:00:00Z")


def pr(number, author="Bot"):
    return dict(number=number, mergedAt=START.isoformat(), mergeCommit=dict(oid="a"*39 + str(number)),
                mergedBy={"__typename": "User"}, autoMergeRequest=None if number == 1 else {"enabledAt": START.isoformat()},
                reviews=dict(nodes=[dict(submittedAt=START.isoformat(),
                                         author={"__typename": author} if author else None)]))


class Evidence(unittest.TestCase):
    def test_follow_up_is_scoped_deduplicated_and_bounded(self):
        prs = [pr(1), pr(2), pr(3, "User"), pr(4, None)]
        prs[1]["reviews"]["nodes"] = [dict(submittedAt="2026-12-08T00:00:00Z",
                                            author={"__typename": "User"})]
        commit = dict(committer=dict(date="2026-12-09T01:00:00Z"),
                      message="Revert fix (#1)\nThis reverts commit " + "a"*39 + "1.")
        bugs = [dict(created_at="2026-12-14T00:00:00Z", description=text)
                for text in ["https://github.com/o/r/pull/1", "o/r#1", "o/r#20", "other/r#2", "o/r#3"]]
        bugs.extend(dict(created_at=at, title="o/r#2") for at in
                    ["2026-12-14T00:00:01Z", "2026-12-06T23:59:59Z"])
        self.assertEqual(weekly.outcomes("o/r", prs, [commit], bugs),
                         dict(merged=4, direct_user_merges=1, no_human_review=2,
                              unknown_review=1, reverted=1, linked_bug=1, either=1))

    def test_dispatch_wait_does_not_restart_on_retry(self):
        def event(key, kind, seconds, actor="host/codex/session"):
            return dict(issue_id=key, event_type=kind, actor=actor, label="queue",
                        created_at=f"2026-12-07T00:00:{seconds:02}Z")
        # A close before the first claim does not remove a label on reopen.
        events = [event(1, "label_added", 0), event(1, "closed", 1),
                  event(2, "label_added", 1),
                  event(2, "label_removed", 2), event(2, "label_added", 3),
                  event(1, "claimed", 4), event(1, "claimed", 6), event(2, "claimed", 9),
                  event(2, "closed", 10), event(1, "closed", 11, "host/shell/s"),
                  event(3, "closed", 12, "legacy")]
        self.assertEqual(weekly.dispatch(events, ["queue"], START),
                         dict(dispatch_n=2, median_dispatch_seconds=5,
                              shell_closes=1, unclassified_closes=1))
        self.assertIsNone(weekly.dispatch([], [], START)["median_dispatch_seconds"])

    def test_only_mature_weeks_once_and_catch_up_after_failure(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(weekly, "collect") as collect:
            path = Path(tmp) / "weeks"
            collect.side_effect = [{}, RuntimeError(), {}, {}]
            weekly.record(path, START)
            weekly.record(path, START)
            later = START + 2 * weekly.WEEK
            with self.assertRaises(RuntimeError):
                weekly.record(path, later)
            weekly.record(path, later)
            self.assertEqual(path.read_text().splitlines(), [
                '{"week": "2026-11-23"}', '{"week": "2026-11-30"}', '{"week": "2026-12-07"}'])

    def test_optional_dispatch_policy_preserves_merge_evidence(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(weekly, "CONFIG", Path(tmp) / "ops.json"):
            weekly.CONFIG.write_text('{"pr_repos":["o/r"]}')
            with patch.object(weekly, "hub", return_value=([], [])), patch.object(
                    weekly, "github", return_value=([pr(1)], [])):
                for policy in [None, '{"require_acceptance":true}']:
                    if policy:
                        weekly.CONFIG.with_name("policy.json").write_text(policy)
                    row = weekly.collect(START)
                    self.assertIsNone(row["median_dispatch_seconds"])
                    self.assertEqual(row["repos"]["o/r"]["merged"], 1)

    def test_incomplete_search_fails_closed(self):
        with patch.object(weekly, "command", return_value=[
                {"data": {"search": {"nodes": [], "issueCount": 1}}}]):
            with self.assertRaises(ValueError):
                weekly.github("o/r", START)
