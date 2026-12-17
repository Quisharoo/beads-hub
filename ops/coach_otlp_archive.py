#!/usr/bin/env python3
"""Archive Coach raw OTLP request bodies to the NAS, then empty them on hel.

Runs daily on the Pro, the one host that reaches both hel and the NAS, from
origin/main via run-latest.sh. The same file also runs on each host as
`python3 - <mode> ...` over SSH stdin, so hel and the NAS need no install.

Parsed traces (observations) stay on hel for debugging. Raw bodies only feed
the trace store's cloud push, which is unused. observations.otlp_request_id
references otlp_requests and the store runs with foreign_keys=ON, so rows stay
and only `body` is emptied. SQLite reuses the freed pages, so no VACUUM.

Host config: ~/.config/beads-hub/coach-otlp-archive.json (see the .example).
"""
import base64
import datetime
import gzip
import hashlib
import json
import os
import shlex
import sqlite3
import subprocess
import sys
from pathlib import Path

KEEP_DAYS = 3  # Raw bodies stay on hel this long. Approved by the owner (hub-w31sl).
CONFIG = Path.home() / ".config/beads-hub/coach-otlp-archive.json"
PENDING = "received_at < ? AND length(body) > 0"


def export(db_path, cutoff, out):
    """Write NDJSON of bodies received before cutoff to out; return its summary."""
    db = sqlite3.connect("file:%s?mode=ro" % db_path, uri=True)
    db.execute("BEGIN")
    digest, rows, size, ids = hashlib.sha256(), 0, 0, []
    query = ("SELECT id, received_at, content_type, headers, body, span_count, pushed_at "
             "FROM otlp_requests WHERE " + PENDING + " ORDER BY id")
    for rid, received, ctype, headers, body, spans, pushed in db.execute(query, (cutoff,)):
        line = (json.dumps({"id": rid, "received_at": received, "content_type": ctype,
                            "headers": headers, "body_b64": base64.b64encode(body).decode(),
                            "span_count": spans, "pushed_at": pushed},
                           separators=(",", ":")) + "\n").encode()
        digest.update(line)
        out.write(line)
        rows, size = rows + 1, size + len(body)
        ids.append(rid)
    out.flush()
    db.close()
    return summary(rows, size, ids, digest)


def verify(path):
    """Read an archive back in full and summarise it the same way export does."""
    digest, rows, size, ids = hashlib.sha256(), 0, 0, []
    with gzip.open(path, "rb") as archive:
        for line in archive:
            digest.update(line)
            record = json.loads(line)
            size += len(base64.b64decode(record["body_b64"]))
            rows += 1
            ids.append(record["id"])
    if len(set(ids)) != rows:
        raise SystemExit("Archive %s repeats request ids. Keep it and rerun the export." % path)
    return summary(rows, size, ids, digest)


def summary(rows, size, ids, digest):
    return {"rows": rows, "body_bytes": size, "min_id": min(ids, default=0),
            "max_id": max(ids, default=0), "ndjson_sha256": digest.hexdigest()}


def blank(db_path, cutoff, min_id, max_id, rows):
    """Empty exactly the exported bodies, or change nothing."""
    db = sqlite3.connect(db_path, timeout=60)
    try:
        db.execute("PRAGMA busy_timeout=60000")
        with db:
            count = db.execute("UPDATE otlp_requests SET body = x'' WHERE id BETWEEN ? AND ? AND " + PENDING,
                               (min_id, max_id, cutoff)).rowcount
            if count != rows:
                raise RuntimeError("would empty %d bodies, archived %d" % (count, rows))
    finally:
        db.close()
    return {"blanked": count}


def remote(host, command):
    """argv that runs a shell command on host. "local" runs it here (tests)."""
    if host == "local":
        return ["bash", "-c", command]
    return ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, command]


def last_json(text, what):
    """The last JSON line of a remote's output; SSH may print warnings before it."""
    for line in reversed(text.splitlines()):
        if line.startswith("{"):
            return json.loads(line)
    raise SystemExit("%s printed no summary: %s" % (what, text.strip()[-500:]))


def run(config, now):
    hel, nas, db, folder = config["hel"], config["nas"], config["db"], config["nas_dir"]
    cutoff = (now - datetime.timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    me = Path(__file__).read_bytes()
    partial = "%s/.otlp-export.partial" % folder
    q = shlex.quote

    with open(__file__, "rb") as script:
        sender = subprocess.Popen(
            remote(hel, "python3 - export %s %s | gzip -1" % (q(db), q(cutoff))),
            stdin=script, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        receiver = subprocess.run(remote(nas, "mkdir -p %s && cat > %s" % (q(folder), q(partial))),
                                  stdin=sender.stdout, capture_output=True, text=True, timeout=7200)
        sender.stdout.close()
        errors = sender.stderr.read().decode()
        sender.stderr.close()
        sender.wait(timeout=60)
        exported = last_json(errors, "hel export")
    if sender.returncode or receiver.returncode:
        raise SystemExit("Archive stream failed (hel %s, NAS %s): %s. Nothing was emptied; rerun."
                         % (sender.returncode, receiver.returncode, receiver.stderr.strip()[-300:]))
    if not exported["rows"]:
        subprocess.run(remote(nas, "rm -f %s" % q(partial)), check=True, timeout=60)
        return {"cutoff": cutoff, "rows": 0}

    check = subprocess.run(remote(nas, "python3 - verify %s" % q(partial)), input=me,
                           capture_output=True, timeout=3600)
    archived = last_json(check.stdout.decode(), "NAS verify")
    if check.returncode or archived != exported:
        raise SystemExit("NAS copy does not match hel (%s vs %s). Nothing was emptied; %s kept for a look."
                         % (archived, exported, partial))
    final = "%s/otlp_requests-%d-%d.ndjson.gz" % (folder, exported["min_id"], exported["max_id"])
    subprocess.run(remote(nas, "[ ! -e %s ] && mv %s %s" % (q(final), q(partial), q(final))),
                   check=True, timeout=60)

    emptied = subprocess.run(
        remote(hel, "python3 - blank %s %s %d %d %d" % (q(db), q(cutoff), exported["min_id"],
                                                        exported["max_id"], exported["rows"])),
        input=me, capture_output=True, timeout=600)
    if emptied.returncode:
        raise SystemExit("Archived to %s but emptying failed: %s. Rerunning archives nothing twice."
                         % (final, emptied.stderr.decode().strip()[-300:]))
    return dict(exported, cutoff=cutoff, archive=final, **last_json(emptied.stdout.decode(), "hel blank"))


def main(argv):
    mode = argv[1] if len(argv) > 1 else "run"
    if mode == "export":
        print(json.dumps(export(argv[2], argv[3], sys.stdout.buffer)), file=sys.stderr)
    elif mode == "verify":
        print(json.dumps(verify(argv[2])))
    elif mode == "blank":
        print(json.dumps(blank(argv[2], argv[3], int(argv[4]), int(argv[5]), int(argv[6]))))
    elif mode == "run":
        path = Path(os.environ.get("COACH_OTLP_ARCHIVE_CONFIG", CONFIG))
        if not path.is_file():
            raise SystemExit("Missing %s. Copy ops/coach-otlp-archive.json.example and fill in the hosts." % path)
        result = run(json.loads(path.read_text()), datetime.datetime.now(datetime.timezone.utc))
        print(json.dumps(result))
    else:
        raise SystemExit("Usage: coach_otlp_archive.py [run|export|verify|blank]")


if __name__ == "__main__":
    main(sys.argv)
