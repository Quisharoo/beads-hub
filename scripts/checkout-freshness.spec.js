import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const hook = new URL('../.claude/hooks/checkout-freshness.sh', import.meta.url)
  .pathname;
const env = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1'
};

/**
 * @param {string} cwd
 * @param {string[]} args
 */
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    env,
    encoding: 'utf8'
  });
/** @param {string} cwd */
const run = (cwd) =>
  execFileSync('bash', [hook], { cwd, env, encoding: 'utf8' });

test('a main checkout behind origin/main says so and names the worktree fix (hub-xw3m6)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'freshness-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin');
  const ahead = join(dir, 'ahead');
  const local = join(dir, 'local');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, ahead);
  writeFileSync(join(ahead, 'f'), '1');
  git(ahead, 'add', 'f');
  git(ahead, 'commit', '-qm', 'one');
  git(ahead, 'push', '-q', 'origin', 'HEAD:main');
  git(dir, 'clone', '-q', origin, local);
  assert.equal(run(local), '', 'a current checkout prints nothing');
  for (const n of ['2', '3']) {
    writeFileSync(join(ahead, 'f'), n);
    git(ahead, 'commit', '-qam', n);
  }
  git(ahead, 'push', '-q', 'origin', 'HEAD:main');
  assert.match(
    run(local),
    /2 commits behind origin\/main.*git worktree add <path> origin\/main/
  );
  git(local, 'switch', '-q', '-c', 'feature');
  assert.equal(run(local), '', 'another branch prints nothing');
});
