import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RELEASE_ANY } from './cli.js';

const SCRIPT = fileURLToPath(new URL('grant-release.sh', import.meta.url));

/** @param {import('node:test').TestContext} t */
async function hub(t) {
  const home = await mkdtemp(join(tmpdir(), 'grant-release-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = join(home, 'config');
  const bin = join(home, 'bin');
  await mkdir(config);
  await mkdir(bin);
  // CI runners and macOS may lack flock; the lock itself is not under test.
  if (spawnSync('flock', ['--version']).status !== 0)
    await writeFile(join(bin, 'flock'), '#!/bin/bash\nexit 0\n', {
      mode: 0o700
    });
  const registry = join(config, 'cli.json');
  await writeFile(
    registry,
    JSON.stringify({
      desk: { sha256: 'a'.repeat(64), tools: ['context', 'issues.release'] },
      lamp: { sha256: 'b'.repeat(64), tools: ['context'] }
    })
  );
  /** @param {...string} args */
  const run = (...args) =>
    spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { PATH: bin + ':' + process.env.PATH, BEADS_CONFIG_DIR: config }
    });
  const read = async () => JSON.parse(await readFile(registry, 'utf8'));
  return { run, read };
}

test('grant adds the gateway release scope once, and revoke removes it', async (t) => {
  const { run, read } = await hub(t);
  for (let i = 0; i < 2; i++) assert.equal(run('desk').status, 0);
  assert.deepEqual((await read()).desk.tools, [
    'context',
    'issues.release',
    RELEASE_ANY
  ]);
  assert.equal(run('--revoke', 'desk').status, 0);
  assert.deepEqual((await read()).desk.tools, ['context', 'issues.release']);
});

test('grant refuses unknown machines and machines that cannot release', async (t) => {
  const { run, read } = await hub(t);
  const before = await read();
  const unknown = run('ghost');
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /No registered machine named ghost/);
  const noRoute = run('lamp');
  assert.notEqual(noRoute.status, 0);
  assert.match(noRoute.stderr, /no issues\.release scope/);
  assert.notEqual(run('bad name').status, 0);
  assert.deepEqual(await read(), before);
});
