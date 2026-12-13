import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAutomationApp } from './automation.js';
import { householdTools, mountHousehold } from './household.js';
import { LOOPBACK, createGatewayServer } from './http.js';
import { ToolError } from './tools.js';

/**
 * @param {import('node:test').TestContext} t
 * @param {string[]} names
 * @param {import('./tools.js').Gateway} gateway
 */
async function fixture(t, names, gateway) {
  const dir = await mkdtemp(join(tmpdir(), 'board-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const work = join(dir, 'work.json'),
    home = join(dir, 'home.json');
  const key = randomBytes(32).toString('hex'),
    other = randomBytes(32).toString('hex');
  /**
   * @param {string} token
   * @param {string[]} tools
   */
  const grant = (token, tools) =>
    JSON.stringify({
      kitchen: {
        sha256: createHash('sha256').update(token).digest('hex'),
        tools
      }
    });

  await writeFile(home, grant(key, names));
  await writeFile(work, grant(other, ['list']));
  let workCalls = 0;
  const app = createAutomationApp(async () => {
    workCalls++;
    return {};
  }, work);
  mountHousehold(app, gateway, home);
  const server = createGatewayServer(app).listen(0, LOOPBACK);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  /**
   * @param {string} path
   * @param {object} [body]
   * @param {string} [token]
   */
  const post = (path, body = {}, token = key) =>
    fetch('http://' + LOOPBACK + ':' + addr.port + path, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream'
      },
      body: JSON.stringify(body)
    });
  /**
   * @param {string} method
   * @param {object} [params]
   */
  const rpc = async (method, params = {}) =>
    (
      await post('/household/mcp', { jsonrpc: '2.0', id: 1, method, params })
    ).json();
  return { rpc, post, home, key, other, workCalls: () => workCalls, grant };
}

test('household HTTP and MCP share a revocable grant and cannot reach work', async (t) => {
  const names = ['add', 'list', 'done', 'plan_meal', 'shopping_list'];
  const meal = {
    id: 'home-abc',
    title: 'Soup',
    labels: ['meal'],
    description: '2026-12-15\nCarrots',
    status: 'open',
    dependencies: ['private']
  };
  let calls = 0;
  const { rpc, post, home, key, other, workCalls, grant } = await fixture(
    t,
    names,
    async (name, actor, req) => {
      calls++;
      assert.equal(actor, 'kitchen');
      if (req.method === 'GET') {
        assert.equal(req.path, '/issues');
        assert.equal(req.params?.status, 'open');
        return {
          items: [
            meal,
            { ...meal, id: 'home-123', labels: ['todo'] },
            { ...meal, id: 'home-buy', labels: ['shopping'], title: 'Milk' }
          ],
          next_cursor: 'more'
        };
      }
      assert.equal(Reflect.get(req.body ?? {}, 'actor'), 'kitchen');
      if (name === 'done') {
        assert.equal(req.path, '/issues/home-abc:close');
        return { issue: { ...meal, status: 'closed' } };
      }
      assert.equal(req.path, '/issues');
      if (name === 'plan_meal')
        assert.equal(
          Reflect.get(req.body ?? {}, 'description'),
          meal.description
        );
      return meal;
    }
  );
  assert.equal((await post('/tools/list')).status, 401);
  assert.equal((await post('/household/tools/list', {}, other)).status, 401);
  assert.equal((await post('/household/mcp', {}, other)).status, 401);
  for (const name of ['show', 'delete', 'sweep', 'claim', 'constructor'])
    assert.equal((await post('/household/tools/' + name)).status, 403);
  assert.equal(
    (await post('/household/tools/add', { title: 'x', actor: 'owner' })).status,
    400
  );
  assert.equal(
    (await post('/household/tools/done', { id: 'hub-abc' })).status,
    400
  );
  assert.equal(
    (await post('/household/tools/list', { board: 'work' })).status,
    400
  );
  assert.equal(
    (
      await post('/household/tools/plan_meal', {
        date: '2026-02-30',
        title: 'Soup'
      })
    ).status,
    400
  );
  assert.deepEqual(
    (await rpc('tools/list')).result.tools.map(
      /** @param {{name:string}} tool */ (tool) => tool.name
    ),
    names
  );
  assert(
    (await rpc('tools/call', { name: 'show', arguments: { id: 'hub-abc' } }))
      .result?.isError || false
  );
  assert.equal(calls, 0);
  assert.equal(
    (await post('/household/tools/add', { title: 'Soup' })).status,
    200
  );
  assert.equal(
    (
      await post('/household/tools/plan_meal', {
        date: '2026-12-15',
        title: 'Soup',
        ingredients: ['Carrots']
      })
    ).status,
    200
  );
  assert.deepEqual(
    await (await post('/household/tools/shopping_list')).json(),
    {
      items: [
        { title: 'Carrots', meal_id: 'home-abc' },
        { title: 'Milk', id: 'home-buy' }
      ],
      next_cursor: 'more'
    }
  );
  const list = await rpc('tools/call', { name: 'list', arguments: {} });
  assert.equal(list.result.structuredContent.items.length, 3);
  assert(!JSON.stringify(list).includes('private'));
  assert.equal(
    (await (await post('/household/tools/done', { id: meal.id })).json())
      .status,
    'closed'
  );
  await writeFile(home, grant(key, ['list']));
  assert.equal(
    (await post('/household/tools/add', { title: 'Soup' })).status,
    403
  );
  assert.equal((await rpc('tools/list')).result.tools.length, 1);
  await writeFile(home, '{}');
  assert.equal((await post('/household/mcp')).status, 401);
  assert.equal((await post('/household/tools/list')).status, 401);
  assert.equal(workCalls(), 0);
  assert.equal(calls, 5);
});

test('one MCP call per shopping turn, undo, rename and filter', async (t) => {
  /** @type {{id:string,title:string,status:string,labels:string[],revision:string}[]} */
  let rows = [];
  const { rpc } = await fixture(
    t,
    householdTools,
    async (_, actor, { method, path, params, body }) => {
      assert.equal(actor, 'kitchen');
      if (path === '/issues:batchCreate') {
        assert.equal(Reflect.get(body ?? {}, 'actor'), actor);
        rows = Reflect.get(body ?? {}, 'items').map(
          /** @param {object} row
           * @param {number} i */
          (row, i) => ({
            ...row,
            id: 'home-' + i,
            status: 'open',
            revision: 'v1'
          })
        );
        return { items: rows };
      }
      if (path === '/issues')
        return { items: rows.filter((r) => r.status === params?.status) };
      const row = rows.find((r) => path.split(':')[0] === '/issues/' + r.id);
      assert(row);
      if (method === 'GET') return row;
      assert.equal(Reflect.get(body ?? {}, 'actor'), actor);
      if (method === 'PATCH' || path.endsWith(':close'))
        assert.equal(Reflect.get(body ?? {}, 'expected_version'), row.revision);
      if (method === 'PATCH')
        Object.assign(row, Reflect.get(body ?? {}, 'patch'));
      else row.status = path.endsWith(':reopen') ? 'open' : 'closed';
      return { issue: row };
    }
  );
  for (const tool of (await rpc('tools/list')).result.tools)
    assert.equal(tool.outputSchema.type, 'object');
  /** @param {string} name
   * @param {object} args */
  async function call(name, args) {
    const { result } = await rpc('tools/call', { name, arguments: args });
    assert(!result.isError, result.content[0].text);
    assert(!result.content[0].text.startsWith('{'));
    return result.structuredContent;
  }
  assert.equal(
    (await call('add', { items: ['Milk', 'Eggs', 'Bread'], shopping: true }))
      .items.length,
    3
  );
  assert.equal((await call('done', { title: 'eggs' })).item.status, 'closed');
  assert.deepEqual((await call('shopping_list', {})).items, [
    { title: 'Milk', id: 'home-0' },
    { title: 'Bread', id: 'home-2' }
  ]);
  assert.equal((await call('done', { title: 'bread' })).item.id, 'home-2');
  assert.equal(
    (await call('list', { kind: 'shopping', status: 'closed', search: 'REA' }))
      .items.length,
    1
  );
  assert.equal((await call('reopen', { id: 'home-2' })).status, 'open');
  assert.equal(
    (await call('edit', { id: 'home-2', title: 'Rye' })).title,
    'Rye'
  );
  assert.deepEqual((await call('list', { kind: 'meal' })).items, []);
});

test('title resolution checks every page and never guesses or leaks upstream failures', async (t) => {
  const { post, rpc } = await fixture(t, ['done'], async (_, __, req) => {
    assert.equal(req.method, 'GET');
    const more = req.params?.cursor;
    return {
      items: [
        { id: more ? 'home-b' : 'home-a', title: 'Milk', status: 'open' }
      ],
      next_cursor: more ? undefined : 'more'
    };
  });
  const path = '/household/tools/done';
  assert.equal(
    (await (await post(path, { title: 'milk' })).json()).candidates.length,
    2
  );
  assert.equal((await post(path, { title: 'mil' })).status, 404);
  assert.equal((await post(path, { id: 'home-a', title: 'Milk' })).status, 400);
  assert(
    (await rpc('tools/call', { name: 'done', arguments: {} })).result.isError
  );
  const offline = await fixture(t, ['list'], async () => {
    throw new ToolError('private', 503);
  });
  const reply = await offline.rpc('tools/call', {
    name: 'list',
    arguments: {}
  });
  assert(reply.result.isError);
  assert.match(reply.result.content[0].text, /unavailable/i);
  assert(!JSON.stringify(reply).includes('private'));
});

test('an uncertain atomic batch or meal can be retried only with the same input', async (t) => {
  const stored = new Map();
  const { post } = await fixture(
    t,
    ['add', 'plan_meal'],
    async (_, actor, { path, body, method }) => {
      if (method === 'GET') return stored.get(path.slice('/issues/'.length));
      assert.equal(path, '/issues:batchApply');
      assert.equal(Reflect.get(body ?? {}, 'actor'), actor);
      const items = Reflect.get(body ?? {}, 'items');
      if (stored.has(items[0].create.id)) throw new ToolError('exists', 409);
      for (const { create } of items) stored.set(create.id, create);
      throw new ToolError('lost response', 503);
    }
  );
  for (const [name, args] of /** @type {const} */ ([
    ['add', { items: ['Milk', 'Bread'], idempotency_key: 'one' }],
    ['plan_meal', { title: 'Soup', date: '2027-01-03', idempotency_key: 'two' }]
  ])) {
    const path = '/household/tools/' + name;
    assert.equal((await post(path, args)).status, 503);
    const retry = await post(path, args);
    assert.equal(retry.status, 200);
    assert(!JSON.stringify(await retry.json()).includes('request_hash'));
    assert.equal(
      (
        await post(path, {
          ...args,
          ...(name === 'add' ? { items: ['Milk'] } : { title: 'Stew' })
        })
      ).status,
      409
    );
  }
  assert.equal(stored.size, 3);
});
