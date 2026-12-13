import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAutomationApp } from './automation.js';
import { mountHousehold } from './household.js';
import { LOOPBACK, createGatewayServer } from './http.js';

test('household HTTP and MCP share a revocable grant and cannot reach work', async (t) => {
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
  const names = ['add', 'list', 'done', 'plan_meal', 'shopping_list'];
  await writeFile(home, grant(key, names));
  await writeFile(work, grant(other, ['list']));
  let workCalls = 0,
    calls = 0;
  const app = createAutomationApp(async () => {
    workCalls++;
    return {};
  }, work);
  const meal = {
    id: 'home-abc',
    title: 'Soup',
    labels: ['meal'],
    description: '2026-12-15\nCarrots',
    status: 'open',
    dependencies: ['private']
  };
  mountHousehold(
    app,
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
    },
    home
  );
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
  assert.equal(JSON.parse(list.result.content[0].text).items.length, 3);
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
  assert.equal(workCalls, 0);
  assert.equal(calls, 5);
});
