import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { joinHub, registerMcpConfig, runCli } from './dibs-cli.js';
import { createStandaloneHub } from './standalone.js';

test('2-command flow: standalone hub + interactive dibs join + CLI tasks + MCP + multi-space isolation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dibs-standalone-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const hub = createStandaloneHub({
    dataDir: dir,
    reclaimIntervalMs: 0
  });
  assert.ok(hub.generatedOwnerKey, 'generates owner key on first init');
  const server = await hub.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    hub.close();
  });

  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // 1. Health endpoint works unauthenticated.
  const health = await (await fetch(`${baseUrl}/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.engine, 'sqlite-wal');

  // 2. Owner creates a custom space via Admin API (no extra OS process or port).
  const spaceRes = await fetch(`${baseUrl}/admin/api/spaces`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${hub.generatedOwnerKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      id: 'house',
      prefix: 'house',
      tools: ['list', 'show', 'ready', 'create', 'claim', 'close']
    })
  });
  assert.equal(spaceRes.status, 201);
  const readOnlyRes = await fetch(`${baseUrl}/admin/api/spaces`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${hub.generatedOwnerKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ id: 'archive', prefix: 'archive', tools: ['list'] })
  });
  assert.equal(readOnlyRes.status, 201);

  // 3. Interactive single-command `dibs join`: starts enrollment, owner approves
  // while join polls, join finishes in one invocation and writes client.json.
  const clientConfig = join(dir, 'client.json');
  const joinPromise = joinHub({
    url: baseUrl,
    actor: 'macbook',
    configPath: clientConfig,
    pollMs: 25,
    timeoutMs: 5000,
    log: () => {}
  });

  // Wait until pending request shows up in owner admin overview, then approve.
  /** @type {{id: string, actor: string, code: string} | undefined} */
  let pendingReq;
  for (let i = 0; i < 40 && !pendingReq; i++) {
    const overview = await (
      await fetch(`${baseUrl}/admin/api/overview`, {
        headers: { Authorization: `Bearer ${hub.generatedOwnerKey}` }
      })
    ).json();
    pendingReq = overview.pending[0];
    if (!pendingReq) await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(pendingReq, 'pending enrollment visible in admin overview');
  assert.equal(pendingReq.actor, 'macbook');
  assert.match(pendingReq.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  const approveRes = await fetch(
    `${baseUrl}/admin/api/enroll/${pendingReq.id}/approve`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hub.generatedOwnerKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        grants: {
          house: ['list', 'show', 'ready', 'create', 'claim', 'close'],
          archive: ['list', 'create']
        }
      })
    }
  );
  assert.equal(approveRes.status, 200);

  const joined = await joinPromise;
  assert.equal(joined.status, 'approved');
  if (joined.status !== 'approved') throw new Error('expected approval');
  assert.equal(joined.config.actor, 'macbook');

  // 4. Register MCP config cleanly without clobbering unrelated servers.
  const mcpFile = join(dir, 'claude.json');
  registerMcpConfig(mcpFile, joined.config);
  const mcpDoc = JSON.parse(await readFile(mcpFile, 'utf8'));
  assert.equal(mcpDoc.mcpServers.dibs.url, `${baseUrl}/mcp`);

  // 5. Run native CLI commands directly against SQLite hub (zero curl/python/bd-hub).
  /** @type {string[]} */
  const lines = [];
  const log = (/** @type {string} */ line) => lines.push(line);

  const created = await runCli(
    [
      'create',
      'Ship Dibs v2',
      '--acceptance',
      'Single SQLite hub serves tasks and MCP',
      '-p',
      '1',
      '-l',
      'ops,repo:dibs',
      '--config',
      clientConfig
    ],
    { log }
  );
  assert.ok(created && typeof created === 'object' && 'id' in created);
  const taskId = String(created.id);

  const ready = await runCli(['ready', '--config', clientConfig], { log });
  assert.equal(ready.items.length, 1);
  assert.equal(ready.items[0].id, taskId);

  const claimed = await runCli(['claim', taskId, '--config', clientConfig], {
    log
  });
  assert.equal(claimed.assignee, 'macbook');

  const closed = await runCli(
    ['close', taskId, '--reason', 'Done', '--config', clientConfig],
    { log }
  );
  assert.equal(closed.status, 'closed');

  // 6. Custom space works over the exact same server & credential with isolation.
  const houseTask = await runCli(
    ['create', 'Fix garden tap', '--space', 'house', '--config', clientConfig],
    { log }
  );
  assert.ok(String(houseTask.id).startsWith('house-'));
  const workList = await runCli(['list', '--config', clientConfig], { log });
  assert.equal(workList.items.length, 1); // does not leak house task

  // A space's tool list caps identity grants on native routes too.
  const capped = await fetch(`${baseUrl}/archive/v0/beads/issues`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${joined.config.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ title: 'Should be refused' })
  });
  assert.equal(capped.status, 403);
  const wrongProject = await fetch(`${baseUrl}/v0/beads/ready`, {
    headers: {
      Authorization: `Bearer ${joined.config.token}`,
      'Bd-Project-Id': 'not-this-project'
    }
  });
  assert.equal(wrongProject.status, 400);
  const cappedRead = await fetch(`${baseUrl}/archive/v0/beads/issues`, {
    headers: { Authorization: `Bearer ${joined.config.token}` }
  });
  assert.equal(cappedRead.status, 200);

  // 7. MCP Streamable HTTP endpoint works directly against SQLite WAL.
  const mcpReply = await (
    await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${joined.config.token}`,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'list', arguments: {} }
      })
    })
  ).json();
  assert.equal(mcpReply.error, undefined);
  assert.equal(mcpReply.result.isError, undefined);
  const mcpPayload = JSON.parse(mcpReply.result.content[0].text);
  assert.equal(mcpPayload.items.length, 1);
  assert.equal(mcpPayload.items[0].id, taskId);

  // 8. Revoking identity cuts off access immediately.
  const revokeRes = await fetch(
    `${baseUrl}/admin/api/identities/macbook/revoke`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${hub.generatedOwnerKey}` }
    }
  );
  assert.equal(revokeRes.status, 200);
  const afterRevoke = await fetch(`${baseUrl}/v0/beads/ready`, {
    headers: { Authorization: `Bearer ${joined.config.token}` }
  });
  assert.equal(afterRevoke.status, 401);
});
