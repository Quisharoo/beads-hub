import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import dispatch


class PublicationSubject(unittest.TestCase):
    def test_normalizes_task_titles(self):
        for title, expected in [
            ("Fix the helper.", "Fix the helper"),
            ("  API\r\n\tRETRY\x00now. . ", "API RETRY now"),
            ("feat(ui): Test…", "feat(ui): Test…"),
            ("\n . .  ", ""),
        ]:
            with self.subTest(title=title):
                row = dict(id="hub-43.1", title=title)
                self.assertEqual(
                    dispatch.publication_subject(row), f"chore: dispatch hub-43.1 {expected}".rstrip()
                )

    def test_header_budget_in_utf16_units(self):
        prefix = "chore: dispatch hub-43 "
        room = 100 - len(prefix)
        for title, expected in [
            ("x" * room + "extra", "x" * room),
            ("x" * (room - 2) + ". more", "x" * (room - 2)),
            ("x" * (room - 2) + "🙂more", "x" * (room - 2) + "🙂"),
            ("x" * (room - 1) + "🙂more", "x" * (room - 1)),
            ("🙂" * 100, "🙂" * (room // 2)),
        ]:
            with self.subTest(title=title):
                subject = dispatch.publication_subject(dict(id="hub-43", title=title))
                self.assertEqual(subject, prefix + expected)

    def test_never_truncates_task_id(self):
        row = dict(id="hub-" + "a" * 100, title="Fix the helper")
        with self.assertRaisesRegex(ValueError, "Task ID"):
            dispatch.publication_subject(row)


class Publication(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        home = Path(temp.name)
        self.root = home / "checkout"
        self.origin = home / "origin.git"
        self.request = home / "request"
        env = dict(
            HOME=str(home),
            PATH=f"{home}:{os.environ['PATH']}",
            GIT_CONFIG_NOSYSTEM="1",
            GIT_ALLOW_PROTOCOL="file",
        )
        environment = patch.dict(os.environ, env, clear=True)
        environment.start()
        self.addCleanup(environment.stop)
        gh = home / "gh"
        gh.write_text(
            '#!/bin/sh\nif [ "$1" = api ]; then echo "[]"; exit 0; fi\nprintf "%s\\n" "$@" > "$HOME/request"\necho https://github.com/org/app/pull/42\n'
        )
        gh.chmod(0o755)
        dispatch.call("git", "init", "-q", "--bare", str(self.origin))
        dispatch.call("git", "init", "-q", str(self.root))
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.com")
        self.git("remote", "add", "origin", str(self.origin))
        self.git("commit", "-q", "--allow-empty", "-m", "chore: initial")
        self.sha = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "--detach", self.sha)
        (self.root / "example.txt").write_text("new content\n")
        self.row = dict(id="hub-43", title="Fix the helper.")
        self.report = dict(files=["example.txt"], summary="Verified the helper")

    def git(self, *args):
        return dispatch.call("git", *args, cwd=self.root)

    def test_external_source_opens_draft_so_auto_merge_skips_it(self):
        for label in ("sentry", "betterstack"):
            with self.subTest(label=label):
                row = dict(self.row, id="hub-4" + label[0], labels=["app", label, "dispatch"])
                self.git("switch", "-q", "--detach", self.sha)
                (self.root / "example.txt").write_text(label + "\n")
                dispatch.publish(row, "org/app", self.root, self.sha, self.report)
                self.assertEqual(self.request.read_text().splitlines()[-3:],
                                 ["--draft", "--label", dispatch.EXTERNAL_LABEL])

    def test_external_reference_without_source_label_still_opens_draft(self):
        row = dict(self.row, labels=["dispatch"], external_ref="betterstack:monitor:8:recurrence:2")
        dispatch.publish(row, "org/app", self.root, self.sha, self.report)
        self.assertIn("--draft", self.request.read_text().splitlines())

    def test_worker_scratch_does_not_block_publication(self):
        # hub-v5lr: a finished fix stopped on "Unreported changes" from the worker's .build/ scripts.
        (self.root / dispatch.SCRATCH / "tmp").mkdir(parents=True)
        (self.root / dispatch.SCRATCH / "repro.sh").write_text("exit 0\n")
        self.assertEqual(dispatch.publish(self.row, "org/app", self.root, self.sha, self.report), "42")
        (self.root / "stray.txt").write_text("not reported\n")
        self.git("switch", "-q", "--detach", self.sha)
        (self.root / "example.txt").write_text("again\n")
        with self.assertRaisesRegex(ValueError, "Unreported changes"):
            dispatch.publish(self.row, "org/app", self.root, self.sha, self.report)

    def test_internal_source_opens_ready_pr(self):
        row = dict(self.row, labels=["ci", "github-actions", "dispatch"])
        dispatch.publish(row, "org/app", self.root, self.sha, self.report)
        self.assertNotIn("--draft", self.request.read_text().splitlines())

    def test_pushes_commit_and_opens_pr(self):
        number = dispatch.publish(self.row, "org/app", self.root, self.sha, self.report)
        self.assertEqual(number, "42")
        branch = "dispatch/hub-43-" + self.sha[:10]
        subject = "chore: dispatch hub-43 Fix the helper"
        self.assertEqual(self.git("log", "-1", "--format=%B"), subject)
        self.assertEqual(self.git("rev-parse", "HEAD^"), self.sha)
        pushed = dispatch.call("git", "rev-parse", branch, cwd=self.origin)
        self.assertEqual(pushed, self.git("rev-parse", "HEAD"))
        self.assertEqual(self.git("show", "HEAD:example.txt"), "new content")
        self.assertEqual(
            self.request.read_text().splitlines(),
            ["pr", "create", "-R", "org/app", "--head", branch, "--title", subject,
             "--body", self.report["summary"]],
        )

    def test_rejected_commit_preserves_staged_work_without_publishing(self):
        hook = self.root / ".git/hooks/commit-msg"
        hook.parent.mkdir(exist_ok=True)
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o755)
        with self.assertRaises(subprocess.CalledProcessError) as failure:
            dispatch.publish(self.row, "org/app", self.root, self.sha, self.report)
        self.assertEqual(failure.exception.cmd[:2], ("git", "commit"))
        self.assertEqual(self.git("rev-parse", "HEAD"), self.sha)
        self.assertEqual(self.git("show", ":example.txt"), "new content")
        self.assertEqual(self.git("status", "--porcelain"), "A  example.txt")
        self.assertEqual(dispatch.call("git", "for-each-ref", cwd=self.origin), "")
        self.assertFalse(self.request.exists())


class ConflictingRepair(unittest.TestCase):
    """hub-916yx.4: the worker cannot run git, so conflicting PRs ended needs:host."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        home = Path(temp.name)
        self.root = home / "checkout"
        self.origin = home / "origin.git"
        environment = patch.dict(os.environ, dict(HOME=str(home), PATH=f"{home}:{os.environ['PATH']}",
                                                  GIT_CONFIG_NOSYSTEM="1", GIT_ALLOW_PROTOCOL="file"), clear=True)
        environment.start()
        self.addCleanup(environment.stop)
        gh = home / "gh"
        gh.write_text('#!/bin/sh\ncase "$2" in view) echo CONFLICTING;; list) echo "[]";; *) echo https://github.com/org/app/pull/42;; esac\n')
        gh.chmod(0o755)
        dispatch.call("git", "init", "-q", "--bare", str(self.origin))
        dispatch.call("git", "init", "-q", "-b", "main", str(self.root))
        for key, value in (("user.name", "Test"), ("user.email", "test@example.com")):
            self.git("config", key, value)
        self.git("remote", "add", "origin", str(self.origin))
        (self.root / "shared.txt").write_text("start\n")
        self.git("add", "shared.txt")
        self.git("commit", "-q", "-m", "chore: initial")
        start = self.git("rev-parse", "HEAD")
        (self.root / "shared.txt").write_text("main\n")
        (self.root / "other.txt").write_text("from main\n")
        self.git("add", "shared.txt", "other.txt")
        self.git("commit", "-q", "-m", "chore: main moves")
        self.main = self.git("rev-parse", "HEAD")
        self.git("push", "-q", "origin", "main")
        self.git("switch", "-q", "--detach", start)
        (self.root / "shared.txt").write_text("pr\n")
        self.git("commit", "-q", "-am", "chore: pr change")
        self.sha = self.git("rev-parse", "HEAD")
        self.row = dict(id="hub-43", title="Fix the helper.")
        previous = patch.object(dispatch, "previous_publication", return_value=None)
        previous.start()
        self.addCleanup(previous.stop)

    def git(self, *args):
        return dispatch.call("git", *args, cwd=self.root)

    def merge(self):
        self.row["merge"] = dispatch.merge_base("org/app", "hub-43", self.root, "42", "main")
        return self.row["merge"]

    def test_supervisor_merges_base_and_publication_commits_the_resolved_merge(self):
        self.assertEqual(self.merge(), {"base": self.main, "conflicted": ["shared.txt"], "staged": ["other.txt"]})
        (self.root / "shared.txt").write_text("pr and main\n")
        report = dict(files=["shared.txt"], summary="Resolved the conflict")
        self.assertEqual(dispatch.publish(self.row, "org/app", self.root, self.sha, report), "42")
        self.assertEqual(self.git("rev-parse", "HEAD^1", "HEAD^2").splitlines(), [self.sha, self.main])
        self.assertEqual(self.git("show", "HEAD:other.txt"), "from main")
        self.assertEqual(self.git("show", "HEAD:shared.txt"), "pr and main")

    def test_unresolved_conflicts_are_never_published(self):
        self.merge()
        with self.assertRaisesRegex(ValueError, "Unresolved merge conflicts"):
            dispatch.publish(self.row, "org/app", self.root, self.sha, dict(files=["other.txt"], summary="x"))
        with self.assertRaises(subprocess.CalledProcessError) as markers:
            dispatch.publish(self.row, "org/app", self.root, self.sha, dict(files=["shared.txt"], summary="x"))
        self.assertEqual(markers.exception.cmd[:3], ("git", "diff", "--cached"))
        self.assertEqual(dispatch.call("git", "for-each-ref", "--format=%(refname)", cwd=self.origin), "refs/heads/main")
        self.assertEqual(self.git("rev-parse", "HEAD"), self.sha)

    def test_clean_merge_publishes_with_no_worker_files(self):
        self.git("checkout", "-q", "--detach", self.main + "^")
        (self.root / "new.txt").write_text("pr only\n")
        self.git("add", "new.txt")
        self.git("commit", "-q", "-m", "chore: pr adds a file")
        self.sha = self.git("rev-parse", "HEAD")
        self.assertEqual(self.merge()["conflicted"], [])
        dispatch.publish(self.row, "org/app", self.root, self.sha, dict(files=[], summary="Merged main"))
        self.assertEqual(self.git("rev-parse", "HEAD^2"), self.main)

    def test_nothing_to_merge_and_unpublished_merges_leave_a_clean_checkout(self):
        self.git("checkout", "-q", "--detach", self.main)
        self.assertIsNone(dispatch.merge_base("org/app", "hub-43", self.root, "42", "main"))
        self.git("checkout", "-q", "--detach", self.sha)
        self.merge()
        dispatch.abort_merge(self.root)
        self.assertEqual(self.git("status", "--porcelain"), "")
        self.assertEqual(self.git("rev-parse", "HEAD"), self.sha)
