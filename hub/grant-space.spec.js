import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('grant-space.sh', import.meta.url));

/** @param {import('node:test').TestContext} t */
async function hub(t) {
  const home = await mkdtemp(join(tmpdir(), 'grant-space-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = join(home, 'config');
  const state = join(home, 'state');
  const bin = join(home, 'bin');
  await mkdir(join(state, 'spaces/house'), { recursive: true });
  await mkdir(config);
  await mkdir(bin);
  // CI runners and macOS may lack flock; the lock itself is not under test.
  if (spawnSync('flock', ['--version']).status !== 0)
    await writeFile(join(bin, 'flock'), '#!/bin/bash\nexit 0\n', {
      mode: 0o700
    });
  await writeFile(
    join(state, 'spaces/house/space.json'),
    JSON.stringify({ port: 18201, tools: ['list', 'ready', 'create'] })
  );
  const registry = join(config, 'cli.json');
  await writeFile(
    registry,
    JSON.stringify({
      desk: { sha256: 'a'.repeat(64), tools: ['context'] },
      lamp: {
        sha256: 'b'.repeat(64),
        tools: ['context'],
        grants: { garden: ['ready'] }
      }
    })
  );
  /** @param {...string} args */
  const run = (...args) =>
    spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: {
        PATH: bin + ':' + process.env.PATH,
        BEADS_CONFIG_DIR: config,
        BEADS_STATE_DIR: state
      }
    });
  const read = async () => JSON.parse(await readFile(registry, 'utf8'));
  return { run, read };
}

test('grant gives a machine every space tool by default, keeping other grants', async (t) => {
  const { run, read } = await hub(t);

  const result = run('lamp', 'house');

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /dibs --space house ready/);
  assert.deepEqual((await read()).lamp.grants, {
    garden: ['ready'],
    house: ['list', 'ready', 'create']
  });
  assert.equal((await read()).lamp.sha256, 'b'.repeat(64));
});

test('grant can name tools, replaces an earlier grant, and revokes', async (t) => {
  const { run, read } = await hub(t);

  assert.equal(run('desk', 'house').status, 0);
  assert.equal(run('desk', 'house', 'ready').status, 0);
  assert.deepEqual((await read()).desk.grants, { house: ['ready'] });

  assert.equal(run('--revoke', 'desk', 'house').status, 0);
  assert.deepEqual((await read()).desk.grants, {});
});

test('grant refuses an unknown machine, space or tool and changes nothing', async (t) => {
  const { run, read } = await hub(t);
  const before = await read();

  const machine = run('ghost', 'house');
  assert.equal(machine.status, 1);
  assert.match(machine.stderr, /No registered machine named ghost/);
  const space = run('desk', 'garage');
  assert.equal(space.status, 1);
  assert.match(space.stderr, /No space named garage\. Spaces: house/);
  const tool = run('desk', 'house', 'delete');
  assert.equal(tool.status, 1);
  assert.match(tool.stderr, /house has no tool: delete/);
  assert.notEqual(run('desk').status, 0);
  assert.deepEqual(await read(), before);
});
