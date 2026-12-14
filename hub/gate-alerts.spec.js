import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gateAlerts } from './gate-alerts.js';

test('one generic alert per newly opened human gate, retried until accepted', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gates-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'token\n');
  /** @type {{id:string,status:string,await_type:string}[]} */
  let items = [];
  let ntfy = 200;
  /** @type {unknown[]} */
  const pushed = [];
  const run = () =>
    gateAlerts({
      directory,
      seenFile: join(directory, 'seen.json'),
      adminUrl: 'https://hub.example.test:10000/admin',
      send: async (url, options) => {
        if (!String(url).startsWith('https://ntfy.sh/'))
          return Response.json({ has_more: false, items });
        pushed.push(options?.body);
        return new Response('', { status: ntfy });
      }
    });
  const gate = { id: 'hub-a', status: 'open', await_type: 'human' };

  items = [gate, { id: 'hub-ci', status: 'open', await_type: 'gh:run' }];
  assert.equal(await run(), 0, 'alerts off');
  await writeFile(join(directory, 'ntfy-topic'), 'a'.repeat(48));
  ntfy = 500;
  await assert.rejects(run(), /ntfy refused/);
  ntfy = 200;
  assert.equal(await run(), 1, 'a failed push is retried');
  assert.equal(await run(), 0, 'no repeat while it stays open');
  items = [];
  assert.equal(await run(), 0, 'resolving sends nothing');
  assert.deepEqual(pushed, ['Decision waiting', 'Decision waiting']);
});

test('runs when started through a release symlink', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gates-link-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await symlink(
    fileURLToPath(new URL('.', import.meta.url)),
    join(directory, 'current')
  );
  const run = spawnSync(
    process.execPath,
    [join(directory, 'current', 'gate-alerts.js')],
    { env: {}, encoding: 'utf8' }
  );
  assert.match(run.stderr, /Set BEADS_EXPECTED_HOST/);
});
