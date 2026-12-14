import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = new URL('autodeploy.sh', import.meta.url).pathname;

/** @param {import('node:test').TestContext} t */
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-autodeploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync('git', args, { cwd: join(dir, 'repo'), encoding: 'utf8' });
  execFileSync('git', [
    'init',
    '-q',
    '--bare',
    '-b',
    'main',
    join(dir, 'origin')
  ]);
  execFileSync('git', ['clone', '-q', join(dir, 'origin'), join(dir, 'repo')], {
    stdio: 'ignore'
  });
  mkdirSync(join(dir, 'repo/hub'));
  // The deployed script records its arguments and exits as the test asks.
  writeFileSync(
    join(dir, 'repo/hub/deploy.sh'),
    'echo "deploy $*" >> "$CALLS"; echo "a log line"; exit "${FAKE_STATUS:-0}"\n'
  );
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
  git('push', '-q', 'origin', 'HEAD:main');
  const sha = git('rev-parse', 'HEAD').trim();
  mkdirSync(join(dir, 'root'));
  writeFileSync(
    join(dir, 'bdh'),
    '#!/bin/sh\necho "bdh $*" >> "$CALLS"\n[ "$1" = create ] && echo hub-new\nexit 0\n',
    { mode: 0o755 }
  );
  const calls = join(dir, 'calls');
  /** @param {Record<string,string>} [extra] */
  const run = (extra = {}) =>
    spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BEADS_HUB_REPO: join(dir, 'repo'),
        BEADS_HUB_ROOT: join(dir, 'root'),
        BEADS_HUB_BDH: join(dir, 'bdh'),
        CALLS: calls,
        ...extra
      }
    });
  const log = () => {
    const text = existsSync(calls) ? readFileSync(calls, 'utf8') : '';
    rmSync(calls, { force: true });
    return text;
  };
  return { dir, sha, run, log };
}

test('deploys main when it moves, and only then (hub-segw.1)', (t) => {
  const { dir, sha, run, log } = fixture(t);
  assert.equal(run().status, 0);
  assert.equal(log(), `deploy deploy ${sha}\n`);
  // deploy.sh writes this on success.
  writeFileSync(join(dir, 'root/deployed'), sha + '\n');
  assert.equal(run().status, 0);
  assert.equal(log(), '', 'redeployed an unchanged main');
});

test('a deferred deploy retries on the next run without filing anything', (t) => {
  const { sha, run, log } = fixture(t);
  const deferred = run({ FAKE_STATUS: '75' });
  assert.equal(deferred.status, 0);
  assert.match(deferred.stdout, /Deferred/);
  assert.equal(log(), `deploy deploy ${sha}\n`);
  assert.equal(run().status, 0);
  assert.equal(log(), `deploy deploy ${sha}\n`);
});

test('a deferral that outlasts the limit files one bead with the reason, then a deploy clears it', (t) => {
  const { dir, sha, run, log } = fixture(t);
  // Seen on 2026-12-14: a stale consumer hook deferred every run for an hour, silently.
  writeFileSync(
    join(dir, 'root/autodeploy.deferred'),
    `${sha} ${Math.floor(Date.now() / 1000) - 7200} \n`
  );
  assert.equal(run({ FAKE_STATUS: '75' }).status, 0);
  const calls = log();
  assert.match(
    calls,
    /bdh create Hub auto-deploy of \w{12} deferred for over 60 minutes/
  );
  assert.match(calls, /a log line/);
  assert.equal(run({ FAKE_STATUS: '75' }).status, 0);
  assert.doesNotMatch(log(), /bdh create/, 'filed once per commit');
  assert.equal(run().status, 0);
  assert.equal(existsSync(join(dir, 'root/autodeploy.deferred')), false);
});

test('a pending migration opens a gate for the owner, once per commit', (t) => {
  const { sha, run, log } = fixture(t);
  assert.equal(run({ FAKE_STATUS: '3' }).status, 0);
  const calls = log();
  assert.match(
    calls,
    /bdh create Hub deploy \w{12} waits on a schema migration/
  );
  assert.match(calls, new RegExp(`--external-ref beads-hub:deploy:${sha}`));
  assert.match(
    calls,
    /bdh gate create --type=human --blocks hub-new --reason approval: .*Recommend: /
  );
  assert.equal(run({ FAKE_STATUS: '3' }).status, 0);
  assert.equal(log(), '', 'a held commit was retried');
});

test('a failed deploy is labelled ops unless the operator routes it', (t) => {
  const { run, log } = fixture(t);
  assert.equal(run({ FAKE_STATUS: '1' }).status, 1);
  assert.match(
    log(),
    /failed; previous release kept -p 2 -l ops --external-ref/
  );
});

test('a failed deploy becomes a bead for agents with the log, once per commit', (t) => {
  const { sha, run, log } = fixture(t);
  assert.equal(
    run({ FAKE_STATUS: '1', BEADS_DEPLOY_FAILURE_LABELS: 'ops,ci-review' })
      .status,
    1
  );
  const calls = log();
  assert.match(
    calls,
    /bdh create Hub auto-deploy of \w{12} failed; previous release kept -p 2 -l ops,ci-review/
  );
  assert.match(calls, new RegExp(`beads-hub:deploy:${sha}`));
  assert.match(calls, /a log line/);
  assert.doesNotMatch(calls, /gate create/);
  assert.equal(run({ FAKE_STATUS: '1' }).status, 0);
  assert.equal(log(), '', 'a failed commit was retried');
});

test('a stale consumer hook gets one auto-merging PR per release, then the deploy retries', (t) => {
  const { dir, sha, run, log } = fixture(t);
  const gh = join(dir, 'gh');
  writeFileSync(
    gh,
    `#!/bin/bash
echo "gh $*" >> "$CALLS"
case "$1 $2" in
  "pr list") [[ -e $GH_STATE/created ]] && echo 1 || echo 0 ;;
  "pr create") touch "$GH_STATE/created" ;;
  "api repos/org/app/git/ref/heads/main") echo basesha ;;
  "api repos/org/app/contents/.claude/hooks/beads-cloud.py?ref="*) echo oldsha ;;
esac
`,
    { mode: 0o755 }
  );
  // deploy.sh leaves these when a consumer's hook is stale.
  writeFileSync(join(dir, 'root/stale-hooks'), 'org/app\n');
  writeFileSync(join(dir, 'root/expected-hook'), 'new hook\n');
  const extra = { FAKE_STATUS: '75', BEADS_HUB_GH: gh, GH_STATE: dir };
  const first = run(extra);
  assert.equal(first.status, 0, first.stderr);
  const calls = log();
  const branch = `beads-hub/cloud-hook-${sha.slice(0, 12)}`;
  assert.match(
    calls,
    new RegExp(
      `gh api -X POST repos/org/app/git/refs -f ref=refs/heads/${branch} -f sha=basesha`
    )
  );
  assert.match(
    calls,
    /gh api -X PUT repos\/org\/app\/contents\/\.claude\/hooks\/beads-cloud\.py .*-f sha=oldsha/
  );
  assert.match(
    calls,
    new RegExp(`content=${Buffer.from('new hook\n').toString('base64')}`)
  );
  assert.match(
    calls,
    new RegExp(`gh pr merge -R org/app ${branch} --auto --squash`)
  );
  assert.doesNotMatch(calls, /bdh create/);
  // The next run retries the deploy but does not open a second PR.
  assert.equal(run(extra).status, 0);
  const again = log();
  assert.match(again, /deploy deploy/);
  assert.doesNotMatch(again, /pr create/);
});
