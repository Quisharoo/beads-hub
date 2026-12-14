import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('prune-backups.sh', import.meta.url));

/**
 * @param {import('node:test').TestContext} t
 * @param {string[]} snapshots
 */
async function backups(t, snapshots) {
  const base = await mkdtemp(join(tmpdir(), 'prune-backups-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const name of [...snapshots, '.pending.AbC123']) {
    await mkdir(join(base, name, 'snapshot'), { recursive: true });
  }
  await writeFile(join(base, 'notes.txt'), 'not a snapshot');
  return base;
}

/**
 * @param {string} base
 * @param {string} today
 */
async function prune(base, today) {
  const run = spawnSync('bash', [SCRIPT, base, today], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return (await readdir(base)).sort();
}

test('keeps the newest 3 and the newest of each of the last 7 days, and prunes the rest', async (t) => {
  const base = await backups(t, [
    '20261214T203402Z',
    '20261214T202111Z',
    '20261214T201546Z',
    '20261214T100335Z', // fourth of the day: not among the newest 3
    '20261213T133502Z',
    '20261213T100000Z', // older the same day
    '20261210T000000Z',
    '20261208T235959Z', // oldest day in the window
    '20261207T120000Z', // outside the window
    '20261129T124806Z'
  ]);
  assert.deepEqual(await prune(base, '20261214'), [
    '.pending.AbC123',
    '20261208T235959Z',
    '20261210T000000Z',
    '20261213T133502Z',
    '20261214T201546Z',
    '20261214T202111Z',
    '20261214T203402Z',
    'notes.txt'
  ]);
});

test('never prunes the newest 3 snapshots, however old (backups may have stopped)', async (t) => {
  const base = await backups(t, [
    '20261001T000000Z',
    '20261002T000000Z',
    '20261003T000000Z',
    '20261004T000000Z'
  ]);
  assert.deepEqual(await prune(base, '20261214'), [
    '.pending.AbC123',
    '20261002T000000Z',
    '20261003T000000Z',
    '20261004T000000Z',
    'notes.txt'
  ]);
});

test('an empty or missing backups directory is not an error', async (t) => {
  const base = await backups(t, []);
  assert.deepEqual(await prune(base, '20261214'), [
    '.pending.AbC123',
    'notes.txt'
  ]);
  const missing = spawnSync(
    'bash',
    [SCRIPT, join(base, 'absent'), '20261214'],
    {
      encoding: 'utf8'
    }
  );
  assert.equal(missing.status, 0, missing.stderr);
});

test('refuses a malformed date instead of guessing', async (t) => {
  const base = await backups(t, ['20261214T203402Z']);
  const run = spawnSync('bash', [SCRIPT, base, 'tomorrow'], {
    encoding: 'utf8'
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /YYYYMMDD/);
  assert.deepEqual(await readdir(base).then((n) => n.sort()), [
    '.pending.AbC123',
    '20261214T203402Z',
    'notes.txt'
  ]);
});
