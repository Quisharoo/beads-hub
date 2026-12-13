import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mountCli } from './cli.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';

test('native CLI gateway enforces registry, route, actor, project and lease boundaries', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'cli-'));
  const file = join(directory, 'cli.json');
  const token = randomBytes(32).toString('hex');
  const sha256 = createHash('sha256').update(token).digest('hex');
  const prior = randomBytes(32).toString('hex');
  const previous_sha256 = createHash('sha256').update(prior).digest('hex');
  const tools = [
    'context',
    'events.watch',
    'issues.list',
    'issues.create',
    'issues.addComment',
    'issues.claim',
    'issues.heartbeat',
    'issues.update',
    'issues.delete',
    'issues.sweep'
  ];
  await writeFile(
    file,
    JSON.stringify({
      desk: {
        previous_sha256,
        sha256,
        tools,
        holders: { 'job-1': 'desk/shell/previous' }
      }
    })
  );
  await writeFile(join(directory, 'gateway-token'), 'internal');
  const app = createGatewayApp();
  let hits = 0;
  mountCli(app, directory, 'workspace', async (url, init) => {
    hits++;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Authorization'), 'Bearer internal');
    assert.equal(headers.get('Bd-Project-Id'), 'workspace');
    assert.equal(headers.has('X-Actor'), false);
    if (String(url).endsWith('/events:watch'))
      return new Response('data: ok\n\n', {
        headers: { 'content-type': 'text/event-stream' }
      });
    if (String(url).endsWith('/context'))
      return Response.json({
        capabilities: [...tools.slice(1), 'project.enforce', 'issues.close']
      });
    if (init?.method === 'PATCH')
      return Response.json({ code: 'stale' }, { status: 409 });
    return Response.json({ url, body: JSON.parse(String(init?.body ?? '{}')) });
  });
  const server = createGatewayServer(app).listen(0, LOOPBACK);
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await rm(directory, { force: true, recursive: true });
  });
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  /** @param {string} path */
  const call = (
    path,
    method = 'POST',
    credential = token,
    project = 'workspace',
    body = '{"Actor":"fake","actor":"other","author":"other","text":"note"}'
  ) =>
    fetch('http://' + LOOPBACK + ':' + addr.port + '/v0/beads/' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + credential,
        'Bd-Project-Id': project,
        'X-Actor': 'fake'
      },
      body: method === 'GET' ? undefined : body
    });
  assert.equal((await call('issues', 'POST', 'bad')).status, 401);
  assert.match(
    (await (await call('issues/job-1:close')).json()).error,
    /owner.*issues.close/
  );
  for (const path of [
    'issues:delete',
    'issues:sweep',
    'issues%3Adelete',
    'issues/abc:close',
    'issues/abc%2Fdef:claim',
    'config/key'
  ])
    assert.equal((await call(path)).status, 403);
  assert.equal((await call('issues/job-1', 'DELETE')).status, 403);
  assert.equal((await call('issues', 'POST', token, 'wrong')).status, 400);
  assert.equal(
    (await call('issues', 'POST', token, 'workspace', 'null')).status,
    400
  );
  assert.equal(hits, 0);
  assert.equal(
    await (await call('events:watch', 'GET')).text(),
    'data: ok\n\n'
  );
  const context = await (await call('context', 'GET')).json();
  assert.deepEqual(context.capabilities, [
    ...tools.slice(1, -2),
    'project.enforce'
  ]);
  assert.equal(
    (await (await call('issues?limit=5', 'GET')).json()).url,
    'http://127.0.0.1:18131/v0/beads/issues?limit=5'
  );
  assert.deepEqual((await (await call('issues')).json()).body, {
    actor: 'desk',
    text: 'note'
  });
  assert.deepEqual((await (await call('issues/job-1/comments')).json()).body, {
    author: 'desk',
    text: 'note'
  });
  assert.equal((await call('issues/job-1', 'PATCH')).status, 409);
  const lease = token + '.shell.' + randomBytes(32).toString('hex');
  const holder = (
    await (await call('issues/job-1:claim', 'POST', lease)).json()
  ).body.actor;
  assert.match(holder, /^desk\/shell\/[a-f0-9]{12}$/);
  assert.equal(
    (await (await call('issues/job-1:heartbeat', 'POST', lease)).json()).body
      .actor,
    holder
  );
  assert.equal(
    (await (await call('issues/job-1:heartbeat', 'POST', prior)).json()).body
      .actor,
    'desk/shell/previous'
  );
  await writeFile(file, '{}');
  assert.equal((await call('issues', 'POST', lease)).status, 401);
});
