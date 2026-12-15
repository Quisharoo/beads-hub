import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { commitMessages, scanPublished } from './scan-published.js';

const script = fileURLToPath(new URL('./scan-published.js', import.meta.url));
// Assembled at runtime, so this file passes the scan it tests.
const IP = ['100', '64', '0', '7'].join('.');
const TAILNET = ['box', 'tail1234', 'ts', 'net'].join('.');
const HOME = (/** @type {string} */ root) => `/${root}/operator/`;

test('published text meets the file rules; machine nicknames pass', () => {
  const found = scanPublished([
    {
      where: 'PR title',
      text: 'Fix the deploy on hel (seen from the Pro and the Air)'
    },
    {
      where: 'PR body',
      text: [
        'Restarted beads-hub-ops-sync.service; reads ~/.config/beads-hub/ops.json.',
        `It reached ${IP} over ${TAILNET}.`,
        `Logs are in ${HOME('home')}services/beads-hub.`,
        'Local only: 127.0.0.1'
      ].join('\n')
    },
    { where: 'commit abc', text: null }
  ]);
  assert.deepEqual(found, [
    { where: 'PR body', line: 2, rule: 'tailnet DNS name' },
    { where: 'PR body', line: 3, rule: 'home directory path' }
  ]);
  assert.deepEqual(scanPublished([{ where: 'x', text: `ping ${IP}` }]), [
    { where: 'x', line: 1, rule: 'IPv4 address' }
  ]);
});

/** @param {import('node:test').TestContext} t */
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-published-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
      { cwd: dir, encoding: 'utf8' }
    ).trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git(
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'Fix it on hel\n\nSeen on hel at 17:57.'
  );
  git('commit', '-q', '--allow-empty', '-m', `Reach it at ${IP}`);
  return { dir, base, head: git('rev-parse', 'HEAD') };
}

test('every commit in the PR is scanned, with its own location', (t) => {
  const { dir, base, head } = repo(t);
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const found = scanPublished(commitMessages(base, head));
    assert.equal(found.length, 1);
    assert.match(found[0].where, /^commit [\da-f]{12}$/);
    assert.equal(found[0].rule, 'IPv4 address');
  } finally {
    process.chdir(cwd);
  }
});

test('in CI a breach fails with the rule and the fix; clean text passes', (t) => {
  const { dir, base } = repo(t);
  const run = (/** @type {string} */ body) => {
    const event = join(dir, 'event.json');
    writeFileSync(
      event,
      JSON.stringify({
        // An empty commit range: only the title and body are under test here.
        pull_request: {
          title: 'T',
          body,
          base: { sha: base },
          head: { sha: base }
        }
      })
    );
    return spawnSync(process.execPath, [script], {
      cwd: dir,
      env: { ...process.env, GITHUB_EVENT_PATH: event },
      encoding: 'utf8'
    });
  };
  const clean = run('Deployed on hel.');
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /passed/);
  const bad = run(`See ${HOME('Users')}code`);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /::error::PR body, line 1: home directory path/);
  assert.match(bad.stderr, /operator-owned configuration \(AGENTS\.md\)/);
});
