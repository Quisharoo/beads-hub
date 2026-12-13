import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { enrollment } from './enroll.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';

test('one-time enrollment separates public requests from owner consent', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'enroll-'));
  const file = join(directory, 'cli.json');
  await writeFile(file, '{}');
  const privateApp = createGatewayApp();
  let time = 0;
  const host = 'hub.example.test';
  const owner = 'operator@example.test';
  const origin = 'https://' + host + ':10000';
  const app = enrollment(
    privateApp,
    directory,
    'workspace',
    { host, owner },
    () => time
  );
  /** @param {typeof app} listener */
  async function start(listener) {
    const server = createGatewayServer(listener).listen(0, LOOPBACK);
    t.after(() => {
      server.close();
      server.closeAllConnections();
    });
    await once(server, 'listening');
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    return 'http://' + LOOPBACK + ':' + addr.port;
  }
  t.after(() => rm(directory, { recursive: true, force: true }));
  const gateway = await start(app);
  const admin = await start(privateApp);
  const script = await (await fetch(gateway + '/install')).text();
  assert.match(script, /host=hub\.example\.test/);
  assert.match(script, /self-check/);
  assert.equal(spawnSync('bash', ['-n'], { input: script }).status, 0);
  const token = randomBytes(32).toString('hex');
  const digest = createHash('sha256').update(token).digest('hex');
  const headers = { Authorization: 'Bearer ' + token };
  const identity = () => fetch(gateway + '/identity', { headers });
  assert.equal((await identity()).status, 401);
  assert.equal(
    (await fetch(gateway + '/tools/issues.list', { method: 'POST' })).status,
    404
  );
  assert.equal(
    (await fetch(gateway + '/client/beads-attribution.py')).status,
    401
  );
  assert.equal(
    (await fetch(gateway + '/enroll', { method: 'POST', body: 'bad' })).status,
    400
  );
  async function enroll() {
    const link = await (
      await fetch(gateway + '/enroll', { method: 'POST', body: digest })
    ).text();
    assert.equal(new URL(link).origin, origin);
    return new URL(link).pathname;
  }
  let path = await enroll();
  /** @param {string} url */
  function approve(url, login = owner, from = origin, method = 'POST') {
    return new Promise((resolve, reject) => {
      request(
        url + path,
        {
          method,
          headers: {
            Host: host + ':10000',
            Origin: from,
            'Tailscale-User-Login': login
          }
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        }
      )
        .on('error', reject)
        .end();
    });
  }
  assert.equal(await approve(gateway), 404);
  assert.equal(await approve(admin, 'other'), 403);
  assert.equal(await approve(admin, owner, 'https://other.example.test'), 403);
  assert.equal(await approve(admin, owner, origin, 'GET'), 200);
  assert.equal((await identity()).status, 401);
  time = 600000;
  assert.equal(await approve(admin), 410);
  if (spawnSync('flock', ['--version']).status !== 0) return;
  path = await enroll();
  assert.equal(await approve(admin), 200);
  assert.equal(await approve(admin), 410);
  const info = await (await identity()).text();
  assert.match(info, /^client-[a-f0-9]+ workspace context /);
  assert.match(info, /issues.update/);
  assert.doesNotMatch(info, /delete|sweep/);
  assert.ok(!(await readFile(file, 'utf8')).includes(token));
  assert.equal(
    (await fetch(gateway + '/client/beads-attribution.py', { headers })).status,
    200
  );
  path = await enroll();
  assert.equal(await approve(admin), 500);
  assert.equal(await (await identity()).text(), info);
});
