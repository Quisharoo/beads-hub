#!/usr/bin/env python3
"""Raw OTLP bodies reach the NAS intact before hel empties them; parsed traces never change."""
import datetime
import gzip
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("archive", Path(__file__).with_name("coach_otlp_archive.py"))
archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive)

NOW = datetime.datetime(2026, 12, 17, 12, 0, tzinfo=datetime.timezone.utc)
OLD, NEW = "2026-12-10T08:00:00.000Z", "2026-12-16T08:00:00.000Z"


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.db = self.dir / "lite.db"
        db = sqlite3.connect(self.db)
        db.executescript("""
            PRAGMA foreign_keys = ON;
            CREATE TABLE otlp_requests (id INTEGER PRIMARY KEY, received_at TEXT NOT NULL,
              content_type TEXT NOT NULL, headers TEXT NOT NULL, body BLOB NOT NULL,
              span_count INTEGER NOT NULL, pushed_at TEXT);
            CREATE TABLE observations (id TEXT PRIMARY KEY, output TEXT,
              otlp_request_id INTEGER REFERENCES otlp_requests(id));
        """)
        for rid, at in [(1, OLD), (2, OLD), (3, OLD), (4, NEW)]:
            db.execute("INSERT INTO otlp_requests VALUES (?, ?, 'application/x-protobuf', '{}', ?, 1, NULL)",
                       (rid, at, bytes([rid]) * 1000))
            db.execute("INSERT INTO observations VALUES (?, 'answer', ?)", ("span%d" % rid, rid))
        db.commit()
        db.close()

    def bodies(self):
        db = sqlite3.connect(self.db)
        rows = dict(db.execute("SELECT id, length(body) FROM otlp_requests"))
        obs = db.execute("SELECT id, output, otlp_request_id FROM observations ORDER BY id").fetchall()
        broken = db.execute("PRAGMA foreign_key_check").fetchall()
        db.close()
        return rows, obs, broken

    def run_job(self):
        config = self.dir / "config.json"
        config.write_text(json.dumps({"hel": "local", "nas": "local", "db": str(self.db),
                                      "nas_dir": str(self.dir / "nas")}))
        with patch.dict(os.environ, {"COACH_OTLP_ARCHIVE_CONFIG": str(config)}):
            return archive.run(json.loads(config.read_text()), NOW)


class ArchiveThenEmpty(Base):
    def test_old_bodies_reach_the_nas_and_then_empty_on_hel(self):
        _, observations, _ = self.bodies()
        result = self.run_job()
        self.assertEqual((result["rows"], result["blanked"], result["min_id"], result["max_id"]), (3, 3, 1, 3))
        self.assertEqual(archive.verify(result["archive"])["ndjson_sha256"], result["ndjson_sha256"])
        rows, after, broken = self.bodies()
        self.assertEqual(rows, {1: 0, 2: 0, 3: 0, 4: 1000}, "only bodies older than KEEP_DAYS empty")
        self.assertEqual(after, observations, "parsed traces are untouched")
        self.assertEqual(broken, [], "every observation still finds its request row")

    def test_a_second_run_archives_nothing_twice(self):
        self.run_job()
        self.assertEqual(self.run_job(), {"cutoff": "2026-12-14T12:00:00.000Z", "rows": 0})
        self.assertEqual(len(list((self.dir / "nas").glob("*.ndjson.gz"))), 1)

    def test_a_mismatched_nas_copy_empties_nothing(self):
        def corrupt(host, command):
            if " verify " in command:
                return ["bash", "-c", "echo '{\"rows\": 0}'"]
            return ["bash", "-c", command]
        with patch.object(archive, "remote", corrupt):
            with self.assertRaisesRegex(SystemExit, "Nothing was emptied"):
                self.run_job()
        self.assertEqual(self.bodies()[0], {1: 1000, 2: 1000, 3: 1000, 4: 1000})

    def test_emptying_refuses_a_count_that_differs_from_the_archive(self):
        with self.assertRaisesRegex(RuntimeError, "would empty 3 bodies, archived 2"):
            archive.blank(str(self.db), "2026-12-14T12:00:00.000Z", 1, 3, 2)
        self.assertEqual(self.bodies()[0][1], 1000)

    def test_export_and_verify_agree_on_the_same_bytes(self):
        out = io.BytesIO()
        exported = archive.export(str(self.db), "2026-12-14T12:00:00.000Z", out)
        path = self.dir / "a.ndjson.gz"
        path.write_bytes(gzip.compress(out.getvalue()))
        self.assertEqual(archive.verify(path), exported)
        self.assertEqual(exported["body_bytes"], 3000)


if __name__ == "__main__":
    unittest.main()
