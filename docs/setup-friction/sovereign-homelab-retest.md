# Setup friction: sovereign homelab, retest

Bead: hub-16mth. Docs read from `main` at dc2ed3c. Earlier run:
[sovereign-homelab.md](sovereign-homelab.md), read only after this attempt.

**Who:** a privacy-first self-hoster with one always-on Linux box (a Raspberry
Pi or a small x86 home server) on a home LAN. No GitHub account, no Tailscale,
no cloud services. Chat is a self-hosted Matrix homeserver, or Buzz.

**Method:** start from [core setup](../core-setup.md) and follow only this
repository's docs. A cloud container (x86-64, Node 22.23, Go 1.24.7, no systemd
user bus) stood in for the hub host, with a scratch `HOME` for the hub and
another for the client. No real accounts, tokens, machines or external services.
The hub name was the placeholder `hub.home.example.test`, mapped to loopback in
`/etc/hosts`.

**How far it got:** a full core hub and one enrolled client, with no Tailscale
and no GitHub account. The deploy prepared a release (gateway tests, installer
hash, core build) and stopped at `systemctl --user`, as expected in a container
without a user manager. I then started Dolt, core and gateway by hand from their
unit files and reran the deploy's own health probes. All passed. Caddy fronted
443 and 10000 with the runbook's profile. I signed in to `/admin` with an owner
key, approved the client, and ran `bdh health`, `bdh setup`, `bdh create` and
`bdh close`. A manual run of `hub/backup.sh` wrote a snapshot.

## Log

| #   | Step                                    | What happened                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Kind                |
| --- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 1   | README "Made for"                       | Still "an always-on Linux computer and Tailscale". It does point owners at core setup now.                                                                                                                                                                                                                                                                                                                                                                                         | Platform assumption |
| 2   | Core setup, "Tailscale is required"     | Says deploy needs Tailscale and "there is no documented non-Tailscale front door … hub-uqrf8 tracks that gap. Do not try to bolt one on". The runbook's [Without Tailscale](../beads-hub.md#without-tailscale), decision 0007, `deploy.env.example` and `deploy.sh` all ship one: `BEADS_FRONT_DOOR=proxy` plus owner-key approval. I found it only by grepping for "caddy". A reader who trusts the page stops here.                                                              | Blocker (docs)      |
| 3   | Core setup, steps 1, 4 and 6            | All three are Tailscale-only (join a tailnet, `owner` login in `enroll.json`, `tailscale serve`/`funnel`). The proxy path changes all three, and core setup links none of it. I followed the runbook section for those steps.                                                                                                                                                                                                                                                      | Docs gap            |
| 4   | Binaries                                | Beads v1.4.0 `checksums.txt` verified the amd64 tarball. Dolt v2.7.5 has no checksums file at the obvious release URL, and the docs give no hash or location. I installed it unverified, which "verify the upstream checksums" does not allow.                                                                                                                                                                                                                                     | Guess               |
| 5   | Running `dolt version` by hand          | It prints "unable to query latest released Dolt version": it phones home. Deploy turns off the version check only in its isolated Dolt config. The binary also contains `eventsapi.dolthub.com` and a `metrics.disabled` setting. The docs never mention Dolt usage metrics, and the Dolt unit sets no `DOLT_ROOT_PATH`, so I could not tell whether `sql-server` reports anything. Not verified either way.                                                                       | Privacy, unknown    |
| 6   | `bd init` on the hub                    | Printed a notice that anonymous usage metrics are on ("Prefer to opt out? `bd metrics off`") and tried to reach `gastownhall-eventsapi.com` (the container proxy blocked it). The client installer turns metrics off and `bdh health` shows `metrics=off`. Nothing does that for the hub host's own `bd`, the core built from source, or reclaim. The hub docs never say so. I set `BD_DISABLE_METRICS=1` and `DO_NOT_TRACK=1` by hand.                                            | Privacy             |
| 7   | `deploy.env`                            | `BEADS_EXPECTED_HOST=hub.home.example.test`, `BEADS_FRONT_DOOR=proxy`, `BEADS_RELEASE_ORIGIN=<my checkout's origin>`. Accepted. The proxy step says to point "a public DNS name" at the host, so a LAN-only name is off the documented path.                                                                                                                                                                                                                                       | Decision            |
| 8   | `enroll.json`                           | `{"host", "approval": "owner-key", "owner_key_sha256"}` from the runbook. Key made with `openssl rand -hex 32`, digest with `sha256sum`. No external credential. Core setup's step 4 example (with `owner` set to a Tailscale login) would have made deploy refuse the proxy front door.                                                                                                                                                                                           | Credential (local)  |
| 9   | Deploy: release preparation             | `npm ci`, 136 gateway tests, the installer hash: all fine. `hub/prepare-core.sh` fetched the Beads source from `codeload.github.com`, which this container's proxy blocks. I rebuilt the archive with `git archive` from a clone, got the pinned SHA-256 exactly, and served it through a `curl` shim. An offline hub needs the same trick, and the docs don't offer it.                                                                                                           | Outbound dependency |
| 10  | Deploy: core build                      | `GOTOOLCHAIN=go1.27.3` downloaded the toolchain and about 200 modules from Google's Go proxy. Worked, unannounced. The runbook says the core is built "unpatched", but `prepare-core.sh` applies `core-memory-author.patch`.                                                                                                                                                                                                                                                       | Outbound dependency |
| 11  | Deploy: activation                      | `systemctl --user daemon-reload` failed ("Failed to connect to bus") and rollback ran cleanly. Expected in this container. Lingering and the user manager are now on core setup's needs list.                                                                                                                                                                                                                                                                                      | Container limit     |
| 12  | Replaying activation by hand: `bd init` | `deploy.sh` line 434 runs the stock `bd init` right after `dolt-root.sh ensure` has set the root password. By hand that failed with `Error 1045: Access denied for user 'root'`. `dolt-root.sh` itself says `bd init` "reads no credentials file", and `create-space.js` was fixed for this (hub-wtz7r), but `deploy.sh` was not. Rerunning it as `dolt-root.sh with-password bd init …` worked. **Probably a first-deploy failure on any fresh hub.** Not proven through systemd. | Likely bug          |
| 13  | Health probes                           | Core `ready` read 200, `/tools/ready` 401, `/install` parses, `/install/v2` matches `installer.sha256`, `/v0/beads/context` 401. All as `deploy.sh` expects.                                                                                                                                                                                                                                                                                                                       | Worked              |
| 14  | Caddy                                   | Installed from apt (2.6.2) and ran the runbook profile with `tls internal` in place of ACME, because I have no public name. Caddy, run as root, put its root CA in the system trust store itself, so curl and Go trusted it. The runbook says a custom CA is "not covered yet". With that unsupported setup, the installer on 443 and `/admin` on 10000 worked, and `/tools/*` was 404 through both ports.                                                                         | Guess (worked)      |
| 15  | Container proxy                         | I needed `NO_PROXY=hub.home.example.test` for curl to reach the hub. Container only; a home LAN has no such proxy.                                                                                                                                                                                                                                                                                                                                                                 | Container limit     |
| 16  | Client install                          | Exited 75 with `approval_url=https://<host>:10000/approve/<id>` and a match code, as documented. Its banner still says "Owner approval … :10000 on Tailscale". It downloads `bd` from `github.com` and `release-assets.githubusercontent.com`.                                                                                                                                                                                                                                     | Wording, outbound   |
| 17  | Owner approval                          | `/admin` redirects to `/admin/login`. The owner key sign-in set the session cookie. The approve page showed the match code and work scopes (no delete or sweep). Approve returned 200: "Approved pi-test. Rerun the installer".                                                                                                                                                                                                                                                    | Worked              |
| 18  | Client second run                       | Exit 0. `bdh health`: `connected=true read=ok write=ok delete=no sweep=no metrics=off core=1.4.0 client=1.4.0 wrapper=current`.                                                                                                                                                                                                                                                                                                                                                    | Worked              |
| 19  | Core setup step 8                       | `bdh setup` wrote `AGENTS.md`, `.claude/` and `.codex/` hooks. `bdh create --silent … --acceptance …` gave `hub-krr`, created by the enrolled machine. `bdh close` worked.                                                                                                                                                                                                                                                                                                         | Worked              |
| 20  | Backups                                 | `hub/backup.sh` failed with "empty database name" from the wrong directory. The unit's `WorkingDirectory` (`dolt/beads_hub`) explains why. From there it wrote a snapshot and pruned. It runs as the unit runs, so this is not a bug.                                                                                                                                                                                                                                              | Worked              |
| 21  | `cloud-hook-repos`                      | Core setup says it is required once `enroll.json` exists and may be empty. With it empty, deploy never called `gh`. No GitHub account needed.                                                                                                                                                                                                                                                                                                                                      | Worked              |
| 22  | Release origin                          | Core setup says any origin that equals `BEADS_RELEASE_ORIGIN`. Runbook step 3 still says "the canonical GitHub remote". The script only compares the URLs. A Forgejo mirror should work. Not tested.                                                                                                                                                                                                                                                                               | Guess               |
| 23  | Decision inbox (Matrix or Buzz)         | `channels.json` now picks the channel without code edits, but "GitHub is the only channel today". There is still no Matrix or Buzz channel, so human gates reach me nowhere.                                                                                                                                                                                                                                                                                                       | Missing piece       |
| 24  | Default timers                          | Core setup now lists what a default deploy also starts, says each exits 0 without config, and says a disable lasts only until the next deploy. Useful. I could not run timers here. Auto-deploy "files a bead" every five minutes until I name signers, so I would disable it after each deploy.                                                                                                                                                                                   | Decision            |
| 25  | arm64 and memory                        | Core setup now says plainly that an arm64 hub and the minimum RAM are unverified. Honest, still unknown. Not testable here (x86-64).                                                                                                                                                                                                                                                                                                                                               | Unknown             |

## 1. What worked

- **A hub with no Tailscale and no GitHub account.** `BEADS_FRONT_DOOR=proxy`,
  owner-key approval and the Caddy profile gave a working front door: the
  installer on 443, sign-in and approval on 10000, and no CLI, automation, core
  or Dolt route through the proxy. The client installer needed no change.
- **The owner-key approval flow.** Sign-in, the session cookie, the
  origin-checked forms, the match code and per-scope checkboxes all behaved as
  decision 0007 describes. The installer's pending → approved → rerun loop
  worked first time.
- **Core setup as a page.** The config-file table (who creates each file, which
  are optional), the "what a default deploy also starts" table and the
  optional-extras list cut most of the guesswork of the first run. I skipped
  every owner-estate section with confidence.
- **Release preparation** ran the full gateway suite (136 passing), checked the
  installer hash and built the core, all against pinned checksums. Rebuilding
  the source archive locally matched the pinned SHA-256 byte for byte, so a
  mirrored or offline source is feasible.
- **The data path stays local.** Tokens are generated on the box, registries
  hold digests, and backups are local Dolt snapshots. The client shows
  `metrics=off`.
- **Attribution.** The task I created names the enrolled machine as creator.

## 2. What made it hard, worst first

1. **Core setup says the thing I need does not exist.** The start page says
   Tailscale is required, that no other front door is documented, and that I
   should not try one. The same commit's runbook, decision 0007 and `deploy.sh`
   ship exactly that front door. Steps 1, 4 and 6 are Tailscale-only, and step
   4's `enroll.json` would make a proxy deploy refuse. If I had trusted the
   start page I would have stopped at step 1, as the first run did.
2. **The first deploy probably fails at `bd init`.** `deploy.sh` initializes the
   workspace with the stock `bd` after setting a root password, and doesn't pass
   that password in. By hand that gave `Access denied for user 'root'`. The same
   bug was fixed for spaces (hub-wtz7r) but not here. It needs confirming on a
   real systemd host. If it is real, it stops every new hub, with or without
   Tailscale.
3. **Telemetry nobody mentions on the hub host.** `bd` has anonymous usage
   metrics on by default and tried to reach its events host during `bd init`.
   Dolt checks for updates when run directly and has its own metrics setting.
   The client side turns bd metrics off. Nothing does that on the hub host, for
   the stock `bd` that deploy and reclaim run or for the core. I did not test
   whether `bd serve` itself sends events. No hub doc mentions any of it. For
   this persona that is the first thing to check, and I found it from a blocked
   connection.
4. **No TLS without a public name.** The proxy path wants a public DNS name and
   a publicly trusted certificate. A homelab with `.lan` names or a private CA
   is "not covered yet". It worked here only because Caddy put its own root in
   the system store, which is an unsupported path, and every client would need
   that CA too.
5. **Unannounced outbound calls at release and install time.**
   codeload.github.com for the core source, Google's Go proxy for go1.27.3 and
   its modules, and GitHub release assets for every client's `bd`. None need an
   account. An egress-filtered or offline LAN breaks, and there is still no
   local-tarball or hub-served client option.
6. **No chat channel I can host.** `channels.json` makes the inbox configurable,
   but GitHub is still the only channel, so every human gate is silent for me.
7. **Small inconsistencies that cost trust.** There is no Dolt checksum source,
   the installer says "on Tailscale", the runbook says "canonical GitHub remote"
   and "unpatched", and the README "Made for" still names Tailscale.

## 3. Compared with the earlier report

**Fixed:**

- **The Tailscale hard stop** (old #7, #12, #13, #14, worst item 1).
  `BEADS_FRONT_DOOR=proxy` skips the `tailscale status` check, owner-key
  approval replaces the identity header with a stated threat model, and the
  installer works unchanged because the ports stayed the same. I deployed and
  enrolled a machine.
- **Core only vs. the author's estate** (old #23, #24, worst item 5). Core setup
  separates the minimum hub from the optional extras and names the owner's own
  machines.
- **Stated hardware floor** (old #25, worst item 6). The RAM floor and arm64 are
  now openly marked unverified. They are still unknown, but no longer silent.
- **Channel choice in config** (old #18). `channels.json` selects the decision
  channel, so adding one no longer means editing `gate-alerts.js`.
- **Lingering** is now listed as a host need.

**Still broken:**

- **No Matrix or Buzz channel** (old #17, #18, #20, worst item 2). GitHub is the
  only decision channel.
- **Custom CA** (old #15, worst item 3). Still "not covered yet". It worked here
  only through the system trust store, which is undocumented.
- **Outbound dependencies** (old #4, #5, #16, worst item 4). codeload, the Go
  proxy and GitHub release assets, with no offline or hub-served option.
- **arm64 hub** (old #3). Unverified.
- **"Canonical GitHub remote"** (old #10). Still in the runbook, now
  contradicted by core setup.
- **README "Made for"** (old #1). Still names Tailscale.

**New:**

- Core setup contradicts the runbook on the front door (log #2, #3). This is a
  regression in the docs: the new start page lags the feature.
- `bd init` in `deploy.sh` without the root password (log #12). The earlier run
  never got far enough to hit it.
- Telemetry on the hub host from `bd` and possibly Dolt (log #5, #6). The
  earlier run said "nothing in the data path phones home". That is true of the
  data, but the binaries do report usage unless told not to.
- No upstream checksum source for Dolt (log #4).
- The installer's "on Tailscale" wording is now wrong for proxy hubs (log #16).
  Decision 0007 already lists it as "later".
- Runbook says the core is built "unpatched", but a patch is applied (log #10).

## 4. Verdict

Nearly. Last time I couldn't deploy or approve anything without a Tailscale
account. This time, with Caddy and an owner key, I had a hub, an enrolled client
and a closed task in one sitting, and the approval model is written down well
enough to trust. I would keep using it for the core task list. But I would not
yet tell another self-hoster to start from core setup: the page says the path I
used doesn't exist, the first deploy probably dies at `bd init`, and the hub
host sends usage metrics I had to discover from a blocked connection. Fix those
three, and add a supported private-CA option, and this persona is served. A
Matrix channel for decisions is what would make it a home rather than a tool.
Until then every human gate is silent for me, and I would have to watch the
board myself.
