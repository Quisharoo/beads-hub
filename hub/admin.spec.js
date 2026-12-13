import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { notifications } from './admin.js';
import { enrollment, listenPrivate } from './enroll.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';

test('alerts are opt-in, generic, bounded and independent of provider failures', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'alerts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let time = 0;
  /** @type {{url:string,options?:RequestInit}[]} */
  const calls = [];
  const alerts = notifications(
    dir,
    'https://hub.example.test:10000/admin',
    async (url, options) => {
      calls.push({ url: String(url), options });
      if (calls.length > 1) throw new Error('offline');
      return new Response('ok');
    },
    () => time
  );
  await alerts.notify();
  assert.equal(calls.length, 0);
  await alerts.enable();
  await assert.rejects(alerts.enable());
  assert.equal((await stat(join(dir, 'ntfy-topic'))).mode & 0o777, 0o600);
  await Promise.all([alerts.notify(), alerts.notify()]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/ntfy\.sh\/[a-f0-9]{48}$/);
  assert.equal(calls[0].options?.redirect, 'error');
  assert.equal(calls[0].options?.body, 'Approval waiting');
  assert.deepEqual(calls[0].options?.headers, {
    Cache: 'no',
    Click: 'https://hub.example.test:10000/admin'
  });
  const panel = await alerts.panel();
  const link = calls[0].url.replace('https:', 'ntfy:');
  assert(panel.includes(`href="${link}">Subscribe on this phone</a>`));
  assert.match(panel, /<svg .*<path /);
  assert(!panel.includes('https://'));
  time = 60000;
  await alerts.notify();
  assert.equal(calls.length, 2);
  assert.match(await alerts.panel(), /Delivery failed/);
});

test('owner can deny pending requests and revoke only the reviewed registry version', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'admin-'));
  const file = join(dir, 'cli.json');
  const hash = randomBytes(32).toString('hex');
  const grant = JSON.stringify({ desk: { sha256: hash, tools: ['context'] } });
  await writeFile(file, grant);
  const privateApp = createGatewayApp();
  const host = 'hub.example.test';
  const origin = 'https://' + host + ':10000';
  const app = enrollment(privateApp, dir, 'fixture', { host, owner: 'owner' });
  const server = createGatewayServer(app).listen(0, LOOPBACK);
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const base = 'http://' + LOOPBACK + ':' + addr.port;
  const socket = await listenPrivate(privateApp, dir);
  await once(socket, 'listening');
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    socket.close();
    await rm(dir, { recursive: true, force: true });
  });
  function visit(body = '', owner = 'owner', from = origin) {
    return new Promise((resolve, reject) => {
      request(
        {
          socketPath: join(dir, 'serve.sock'),
          path: '/admin',
          method: body ? 'POST' : 'GET',
          headers: {
            'X-Forwarded-Host': host + ':10000',
            'Tailscale-User-Login': owner,
            Origin: from
          }
        },
        (res) => {
          let content = '';
          res.on('data', (chunk) => {
            content += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode, content }));
        }
      )
        .on('error', reject)
        .end(body);
    });
  }
  assert.equal((await fetch(base + '/admin')).status, 404);
  assert.equal((await visit('', 'stranger')).status, 403);
  assert.equal((await visit('action=enable', 'owner', 'null')).status, 403);
  const digest = randomBytes(32).toString('hex');
  const link = await (
    await fetch(base + '/enroll', { method: 'POST', body: digest })
  ).text();
  const id = new URL(link).pathname.split('/').pop();
  const page = await visit();
  assert.equal(page.status, 200);
  assert(page.content.includes(digest.slice(0, 12)));
  assert(page.content.includes('desk'));
  assert(!page.content.includes(hash));
  assert(!page.content.includes(digest));
  assert.equal((await visit('action=deny&id=' + id)).status, 303);
  assert.equal((await visit('action=deny&id=' + id)).status, 410);
  const version = /name="version" value="([a-f0-9]+)"/.exec(page.content)?.[1];
  assert(version);
  const body = 'action=revoke&actor=desk&kind=cli&version=' + version;
  assert.equal((await visit(body)).status, 400);
  await writeFile(file, grant + '\n');
  assert.equal((await visit(body + '&confirm=yes')).status, 409);
  if (spawnSync('flock', ['--version']).status === 0) {
    await writeFile(file, grant);
    assert.equal((await visit(body + '&confirm=yes')).status, 303);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {});
  }
});
