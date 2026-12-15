import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = new URL('beads-close-merged', import.meta.url).pathname;
const SAFE =
  'beads-close-merged must pass board metadata to gh and bdh only as validated values after -- (turn failures into tests): validate pr, repo and id, skip gates';

/**
 * Runs the script against a board of `issues`, with gh reporting every PR
 * merged. Returns the gh and bdh calls, one argv per line.
 *
 * @param {import('node:test').TestContext} t
 * @param {object[]} issues
 * @param {Record<string, string>} [env]
 */
function run(t, issues, env = {}) {
  const home = mkdtempSync(join(tmpdir(), 'close-merged-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, '.local/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, 'board.json'), JSON.stringify(issues));
  writeFileSync(
    join(bin, 'bdh'),
    '#!/bin/bash\nif [[ $1 == list ]]; then cat "$HOME/board.json"; exit 0; fi\nprintf "bdh %s\\n" "$*" >> "$HOME/calls"\n',
    { mode: 0o755 }
  );
  writeFileSync(
    join(bin, 'gh'),
    '#!/bin/bash\nprintf "gh %s\\n" "$*" >> "$HOME/calls"\necho MERGED\n',
    { mode: 0o755 }
  );
  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: { HOME: home, ...env }
  });
  assert.equal(result.status, 0, result.stderr);
  let calls = '';
  try {
    calls = readFileSync(join(home, 'calls'), 'utf8');
  } catch {
    // No calls.
  }
  return { calls, stderr: result.stderr };
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} metadata
 * @param {string} [issue_type]
 */
const task = (id, metadata, issue_type = 'task') => ({
  id,
  issue_type,
  revision: '123',
  metadata
});

test('closes a task whose PRs merged, passing positionals after --', (t) => {
  const { calls } = run(t, [task('hub-1', { pr: '12,13', repo: 'org/app' })]);
  assert.equal(
    calls,
    'gh pr view --repo org/app --json state -q .state -- 12\n' +
      'gh pr view --repo org/app --json state -q .state -- 13\n' +
      'bdh close --if-revision 123 --reason Linked PRs merged: 12,13 (org/app) -- hub-1\n'
  );
});

test('skips metadata that could become options or extra arguments', (t) => {
  const { calls, stderr } = run(t, [
    task('hub-1', { pr: '--web', repo: 'org/app' }),
    task('hub-2', { pr: '12 --web', repo: 'org/app' }),
    task('hub-3', { pr: '12,', repo: 'org/app' }),
    task('hub-4', { pr: 12, repo: '--repo=evil/app' }),
    task('hub-5', { pr: 12, repo: 'org/app extra' }),
    task('hub-6', { pr: 12, repo: 'org' }),
    task('-hub-7', { pr: 12, repo: 'org/app' })
  ]);
  assert.equal(calls, '', SAFE);
  assert.equal(stderr.match(/^skip /gm)?.length, 7);
});

test('never closes a gate', (t) => {
  const { calls } = run(t, [
    task('hub-g', { pr: '12', repo: 'org/app' }, 'gate')
  ]);
  assert.equal(calls, '', SAFE);
});

test('closes only tasks linked to the allowed repositories', (t) => {
  const { calls } = run(
    t,
    [
      task('hub-1', { pr: '1', repo: 'org/app' }),
      task('hub-2', { pr: '2', repo: 'other/app' }),
      task('hub-3', { pr: '3' })
    ],
    { BEADS_PR_REPOS: 'org/app org/lib', BEADS_DEFAULT_PR_REPO: 'org/lib' }
  );
  assert.match(calls, /-- hub-1$/m);
  assert.doesNotMatch(calls, /other\/app|hub-2/, SAFE);
  assert.match(calls, /-- hub-3$/m);
});

test('leaves claims, gates, recovery and main verification to their owners', (t) => {
  const pr = { pr: '42', repo: 'org/app' };
  const { calls } = run(t, [
    { ...task('hub-1', pr), status: 'blocked' },
    { ...task('hub-2', pr), assignee: 'other' },
    task('hub-3', { ...pr, verify_pr: '42' }),
    task('hub-4', { ...pr, dispatch_run: 123 }),
    task('hub-5', { ...pr, recovery: 'dispatch-recovery:hub-5' }),
    { ...task('hub-6', pr), status: 'open', revision: '456' }
  ]);
  assert.equal(calls.split('gh pr view').length, 2);
  assert.match(calls, /bdh close --if-revision 456 .* -- hub-6/);
});
