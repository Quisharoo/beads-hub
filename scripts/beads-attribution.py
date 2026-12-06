"""Add best-effort caller context to Beads writes, keeping machine leases intact."""
import json
import os
from pathlib import Path
import subprocess
import sys


def caller(env):
    agent = env.get("BEADS_CALLER")
    session = env.get("BEADS_CALLER_SESSION")
    if not agent:
        claude = env.get("CLAUDE_CODE_SESSION_ID") or env.get("CLAUDE_SESSION_ID")
        codex = env.get("CODEX_THREAD_ID") or env.get("CODEX_SESSION_ID")
        if claude or env.get("CLAUDECODE"):
            agent, session = "claude", session or claude
        elif codex:
            agent, session = "codex", session or codex
    result = {"machine": env["BEADS_ACTOR"]}
    if agent:
        result["caller"] = agent
    if session:
        result["session"] = session
    return result


def arguments(args, env):
    end = args.index("--") if "--" in args else len(args)
    flags = args[1:end]
    metadata = {}
    for i, flag in enumerate(flags):
        if flag == "--metadata" or flag.startswith("--metadata="):
            value = flag.partition("=")[2] if "=" in flag else flags[i + 1]
            metadata = json.loads(Path(value[1:]).read_text() if value.startswith("@") else value)
    metadata.setdefault("created_via", caller(env))
    return [*args[:end], "--metadata", json.dumps(metadata), *args[end:]]


def record_claim(binary, row, identity):
    # ready returns a lease snapshot without a revision. Verify that same lease
    # still holds and guard the metadata write with the current revision.
    current = json.loads(subprocess.check_output([binary, "show", row["id"], "--json"]))[0]
    lease = ("status", "assignee", "heartbeat_at", "lease_expires_at", "updated_at")
    if any(current.get(key) != row.get(key) for key in lease):
        raise ValueError("the lease changed")
    result = subprocess.check_output([
        binary, "update", row["id"], "--if-revision", str(current["revision"]),
        "--metadata", json.dumps({"claimed_via": identity}), "--json",
    ])
    row["metadata"] = json.loads(result)[0]["metadata"]


def claim(binary, args, identity):
    want_json = "--json" in args or "--json=true" in args
    result = subprocess.run([binary, *args, "--json"], stdout=subprocess.PIPE)
    if result.returncode:
        sys.stdout.buffer.write(result.stdout)
        sys.exit(result.returncode)
    rows = json.loads(result.stdout)
    for row in rows:
        try:
            record_claim(binary, row, identity)
        except (KeyError, ValueError, IndexError, subprocess.SubprocessError) as error:
            print(f"Claim succeeded; session attribution was not recorded: {error}", file=sys.stderr)
    if want_json:
        print(json.dumps(rows, indent=2))
    elif rows:
        for row in rows:
            print(f"✓ Claimed issue: {row['id']} — {row['title']}")
    else:
        print("○ No ready work to claim")
    sys.exit(0)


def ready_defaults(args):
    # Epics group work; agents claim their children. Keep them out of the ready
    # queue unless the caller filters by type itself.
    typed = ("-t", "--type", "--exclude-type")
    if args[0] != "ready" or any(arg.split("=")[0] in typed for arg in args):
        return args
    return [*args, "--exclude-type=epic"]


if __name__ == "__main__":
    binary, *args = sys.argv[1:]
    args = ready_defaults(args) if args else args
    if args and args[0] in ("ready", "update"):
        # Keep help, overrides of the target database and special output modes
        # on the native path. Follow-up writes must use the same database.
        native = ("--help", "-h", "--db", "--database", "--global", "-C", "--directory",
                  "--quiet", "-q", "--actor", "--", "--claim=false", "--json=false")
        if (("--claim" in args or "--claim=true" in args)
                and not any(arg.split("=")[0] in native or arg in native
                            or arg.startswith("-C") for arg in args)):
            claim(binary, args, caller(os.environ))
        os.execv(binary, [binary, *args])
    try:
        args = arguments(args, os.environ)
    except (ValueError, TypeError, AttributeError, IndexError, OSError):
        # Keep the native CLI's diagnostics for invalid metadata/arguments.
        pass
    os.execv(binary, [binary, *args])
