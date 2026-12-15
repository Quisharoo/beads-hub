"""One private JSON line per mature Monday UTC cohort. See docs/weekly.md."""
from datetime import datetime, timedelta, timezone
import fcntl
import json
from pathlib import Path
import re
from statistics import median

from sync import CONFIG, HOME, command

WEEK = timedelta(days=7)
STATE = HOME / ".local/state/beads-hub"
QUERY = """
query($q:String!, $endCursor:String) {
  search(query:$q,type:ISSUE,first:50,after:$endCursor) {
    issueCount pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number mergedAt mergedBy { __typename } autoMergeRequest { enabledAt }
      mergeCommit { oid }
      reviews(first:100) {
        pageInfo { hasNextPage }
        nodes { submittedAt author { __typename } }
      }
    } }
  }
}"""


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def github(repo, start):
    end = start + WEEK
    search = f"repo:{repo} is:pr merged:{start.date()}..{(end - timedelta(days=1)).date()}"
    pages = command("gh", "api", "graphql", "--paginate", "--slurp",
                    "-f", "query=" + QUERY, "-f", "q=" + search)
    prs = [pr for page in pages for pr in page["data"]["search"]["nodes"]]
    if (len({p["number"] for p in prs}) != len(prs)
            or len(prs) != pages[0]["data"]["search"]["issueCount"]
            or any(p["reviews"]["pageInfo"]["hasNextPage"] for p in prs)):
        raise ValueError(f"Incomplete GitHub search or reviews for {repo}")
    url = (f"repos/{repo}/commits?per_page=100&since={start.date()}T00:00:00Z"
           f"&until={(end + WEEK).date()}T00:00:00Z")
    commits = command("gh", "api", "--paginate", "--slurp", url)
    return prs, [item["commit"] for page in commits for item in page]


def hub(start):
    # Local read-only event projection. The HTTP client doesn't expose close actors.
    def select(query):
        return command(str(HOME / "services/beads-hub/bin/bd"), "sql", query, "--json")

    events = select(f"""SELECT issue_id, event_type, actor, created_at,
        CASE WHEN event_type='label_removed' THEN old_value
             WHEN event_type='label_added' THEN new_value ELSE '' END AS label
        FROM events WHERE created_at < '{(start + WEEK).date()}'
        AND event_type IN ('claimed','closed','label_added','label_removed')
        AND issue_id IN (SELECT issue_id FROM events WHERE event_type IN ('claimed','closed')
            AND created_at >= '{start.date()}' AND created_at < '{(start + WEEK).date()}')
        ORDER BY created_at, event_type DESC""")
    bugs = select(f"""SELECT created_at, title, description, external_ref FROM issues
        WHERE issue_type='bug' AND created_at >= '{start.date()}'
        AND created_at < '{(start + 2 * WEEK).date()}'""")
    return events, bugs


def dispatch(events, labels, start):
    pending, claimed, waits, closures = {}, set(), [], {}
    for event in events:
        key, kind = event["issue_id"], event["event_type"]
        at = timestamp(event["created_at"])
        if kind == "label_added" and event["label"] in labels:
            pending.setdefault(key, {}).setdefault(event["label"], at)
        elif kind == "label_removed":
            pending.get(key, {}).pop(event["label"], None)
        elif kind == "claimed" and pending.get(key) and key not in claimed:
            claimed.add(key)
            if start <= at < start + WEEK:
                waits.append((at - min(pending[key].values())).total_seconds())
        elif kind == "closed":
            pending.pop(key, None)
            if start <= at < start + WEEK:
                closures[key] = event["actor"]
    # Machine-only historical actors cannot distinguish an agent from a person.
    return dict(dispatch_n=len(waits), median_dispatch_seconds=median(waits) if waits else None,
                shell_closes=sum("/shell/" in a for a in closures.values()),
                unclassified_closes=sum("/" not in a for a in closures.values()))


def outcomes(repo, prs, commits, bugs):
    counts = dict(merged=len(prs), direct_user_merges=0, no_human_review=0,
                  unknown_review=0, reverted=0, linked_bug=0, either=0)
    reverts = [(timestamp(c["committer"]["date"]), c["message"]) for c in commits
               if re.search(r"(?im)^(?:revert\b|this reverts commit )", c["message"])]
    reports = [(timestamp(b["created_at"]), "\n".join(b.get(k) or "" for k in
                ("title", "description", "external_ref"))) for b in bugs]
    for pr in prs:
        at = timestamp(pr["mergedAt"])
        if not pr["autoMergeRequest"] and (pr["mergedBy"] or {}).get("__typename") == "User":
            counts["direct_user_merges"] += 1
        authors = {(r["author"] or {}).get("__typename") for r in pr["reviews"]["nodes"]
                   if r["submittedAt"] and timestamp(r["submittedAt"]) <= at}
        if "User" in authors:
            continue
        if authors - {"Bot"}:
            counts["unknown_review"] += 1
            continue
        counts["no_human_review"] += 1
        number = pr["number"]
        sha = pr["mergeCommit"]["oid"]
        ref = rf"(?<![\w.-]){re.escape(repo)}(?:/pull/|#){number}\b|\b{sha}\b"
        reverted = any(at < date <= at + WEEK and re.search(
            rf"{ref}|(?<![\w/.-])#{number}\b", msg, re.I) for date, msg in reverts)
        bug = any(at < date <= at + WEEK and re.search(ref, msg, re.I) for date, msg in reports)
        counts["reverted"] += reverted
        counts["linked_bug"] += bug
        counts["either"] += reverted or bug
    return counts


def collect(start):
    repos = json.loads(CONFIG.read_text())["pr_repos"]
    policy = CONFIG.with_name("policy.json")
    labels = json.loads(policy.read_text()).get("dispatch_labels", []) if policy.exists() else []
    events, bugs = hub(start)
    return dict(**dispatch(events, labels, start),
                repos={repo: outcomes(repo, *github(repo, start), bugs) for repo in repos})


def record(path, now):
    latest = (now - timedelta(days=now.weekday()) - 2 * WEEK).replace(
        hour=0, minute=0, second=0, microsecond=0)
    with path.open("a+") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        stream.seek(0)
        start = latest
        for line in stream:
            start = timestamp(json.loads(line)["week"] + "T00:00:00Z") + WEEK
        while start <= latest:
            row = dict(week=str(start.date()), **collect(start))
            stream.write(json.dumps(row) + "\n")
            stream.flush()
            start += WEEK


if __name__ == "__main__":
    record(STATE / "weekly.jsonl", datetime.now(timezone.utc))
