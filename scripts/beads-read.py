"""Keep common task searches usable on Beads HTTP backends without search."""
import json
import re
import subprocess
import sys


def filtered_list(args):
    command, *flags = args
    flags = [part for arg in flags for part in
             (["-n", arg[2:]] if re.fullmatch(r"-n\d+", arg) else [arg])]
    query = None
    titles = []
    limit = 50 if command == "search" else None
    output_json = "--json" in flags or "--json=true" in flags
    forwarded = ["list"]
    if command == "search":
        forwarded.append("--all")
        if flags and not flags[0].startswith("-"):
            query = flags.pop(0)
    i = 0
    while i < len(flags):
        flag, sep, value = flags[i].partition("=")
        if flag in ("--query", "--title", "--title-contains", "--limit", "-n"):
            if not sep:
                i += 1
                if i == len(flags):
                    return None
                value = flags[i]
            if flag == "--query":
                if command != "search" or query is not None:
                    return None
                query = value
            elif flag in ("--limit", "-n"):
                try:
                    limit = int(value)
                except ValueError:
                    return None
                if limit < 0:
                    return None
            else:
                titles.append(value.casefold())
        elif flag == "--status" and (value == "all" if sep else i + 1 < len(flags) and flags[i + 1] == "all"):
            forwarded.append("--all")
            i += not sep
        elif flag in ("--json", "--long", "--quiet", "-q"):
            if flag != "--json":
                return None  # Retain native formatting rather than imitate it.
        else:
            forwarded.append(flags[i])
        i += 1
    if command == "search" and not query:
        return None
    return forwarded + ["--limit=0", "--json"], query, titles, limit, output_json


def main(binary, args):
    # Native backends, invalid commands and unrelated failures keep their exact
    # output and exit status. Never interpret authentication errors as no hits.
    original = subprocess.run([binary, *args], capture_output=True)
    missing = re.search(rb'capability "issues\.list\.(?:search|title)" not advertised', original.stderr)
    parsed = filtered_list(args) if original.returncode and missing else None
    if parsed is None:
        sys.stdout.buffer.write(original.stdout)
        sys.stderr.buffer.write(original.stderr)
        return original.returncode
    forwarded, query, titles, limit, output_json = parsed
    result = subprocess.run([binary, *forwarded], capture_output=True)
    if result.returncode:
        sys.stdout.buffer.write(result.stdout)
        sys.stderr.buffer.write(result.stderr)
        return result.returncode
    rows = json.loads(result.stdout)
    if query:
        needle = query.casefold()
        id_query = re.fullmatch(r"[a-z][a-z0-9_]*-[a-z0-9.]+", needle)
        rows = [r for r in rows if (r["id"].casefold().startswith(needle) if id_query
                                   else needle in r.get("title", "").casefold())]
    rows = [r for r in rows if all(t in r.get("title", "").casefold() for t in titles)]
    if limit:
        rows = rows[:limit]
    if output_json:
        print(json.dumps(rows, indent=2))
    else:
        for row in rows:
            print(f"{row['id']} [P{row['priority']}] [{row['issue_type']}] [{row['status']}] {row['title']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
