"""Loopback receiver for GitHub workflow_run wakeups. Only gh supplies evidence."""
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import subprocess
import sys
import threading
import time

import sync


def delivery(event, signature, body, secret, config):
    expected = b"sha256=" + hmac.digest(secret, body, "sha256").hex().encode()
    if not secret or not hmac.compare_digest(signature.encode("latin1"), expected):
        return 403
    if event != "workflow_run":
        return 204
    try:
        payload = json.loads(body)
        run = payload["workflow_run"]
        if (payload["action"] != "completed" or run["head_branch"] != "main"
                or payload["repository"]["full_name"] != config["workflow_repo"]):
            return 204
        modes = config.get("workflow_modes", {})
        paths = {".github/workflows/" + sync.workflow_file(name, modes)
                 for name in config["workflows"]}
        return 202 if run["path"] in paths else 204
    except (ValueError, KeyError, TypeError, RecursionError):
        return 400


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def do_POST(self):
        if self.path != "/workflow-run":
            return self.send_error(404)
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.send_error(400)
        if not 0 < length <= 2 ** 20 or "Transfer-Encoding" in self.headers:
            return self.send_error(413)
        body = self.rfile.read(length)
        if len(body) != length:
            return self.send_error(400)
        status = delivery(self.headers.get("X-GitHub-Event"), self.headers.get("X-Hub-Signature-256", ""),
                          body, self.server.secret, sync.load_config())
        if status == 202:
            self.server.pending.set()
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()


def reconcile(pending):
    # Coalesce bursts. Clearing before starting preserves arrivals during a scan.
    while pending.wait():
        pending.clear()
        result = subprocess.run([sys.executable, str(Path(__file__).with_name("sync.py")), "--ci-only", "--apply"])
        if result.returncode:
            print("CI sync failed, retrying in one minute", file=sys.stderr)
            pending.set()
            time.sleep(60)


def main():
    secret = sync.CONFIG.with_name("workflow-webhook.secret").read_bytes().strip()
    if not secret:
        raise ValueError("Empty workflow webhook secret")
    with HTTPServer(("127.0.0.1", 18139), Handler) as server:
        server.secret = secret
        server.pending = threading.Event()
        # Catch up after a restart, including interrupted deliveries.
        server.pending.set()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        reconcile(server.pending)


if __name__ == "__main__":
    main()
