import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('prune-releases.sh', import.meta.url));

/** @param {number} n */
const sha = (n) => n.toString(16).padStart(40, '0');

test('keeps the newest prepared releases and every pinned one, deletes the rest', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'prune-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Release 1 is oldest. 13 is unprepared (a build that failed).
  for (let n = 1; n <= 14; n++) {
    const dir = join(root, 'releases', sha(n));
    await mkdir(dir, { recursive: true });
    if (n !== 13) await writeFile(join(dir, '.prepared'), '');
    await utimes(dir, n * 1000, n * 1000);
  }
  await mkdir(join(root, 'releases', '.stage.abc'));

  const run = spawnSync('bash', [
    SCRIPT,
    root,
    '3',
    sha(14),
    'releases/' + sha(2)
  ]);
  assert.equal(run.status, 0, run.stderr.toString());

  const left = (await readdir(join(root, 'releases'))).sort();
  // Active 14 and prior 2 are pinned; the three newest prepared are 12, 11, 10.
  assert.deepEqual(
    left,
    ['.stage.abc', sha(2), sha(10), sha(11), sha(12), sha(14)].sort()
  );
});

test('refuses a keep count that would delete every rollback target', () => {
  const run = spawnSync('bash', [SCRIPT, '/nonexistent', '0']);
  assert.equal(run.status, 64);
});

test('a newline in a non-release name cannot prune outside releases', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'prune-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, sha(1)));
  await mkdir(join(root, 'releases', 'other\n' + sha(1)), { recursive: true });
  await mkdir(join(root, 'releases', sha(2)));

  const run = spawnSync('bash', [SCRIPT, root, '1'], { cwd: root });
  assert.equal(run.status, 0, run.stderr.toString());
  assert.deepEqual((await readdir(root)).sort(), [sha(1), 'releases']);
  assert.deepEqual(await readdir(join(root, 'releases')), ['other\n' + sha(1)]);
});
