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
    'issues.batchCreate',
    'issues.batchApply',
    'issues.release',
    'issues.batchClose',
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
  for (const [path, body] of /** @type {const} */ ([
    ['issues', { Sender: 'other' }],
    ['issues/job-1', { patch: { Assignee: 'other' } }],
    ['issues/job-1', { patch: { assignee: '' } }],
    [
      'issues/job-1',
      { force_assignee_transfer: true, patch: { assignee: 'desk' } }
    ],
    ['issues/job-1', { expected_assignee: 'other' }],
    ['issues/job-1', { patch: { closed_by_session: 'other' } }],
    ['issues/job-1:release', { force: true }],
    ['issues:batchCreate', { items: [{ assignee: 'other' }] }],
    [
      'issues:batchApply',
      { items: [{ update: { patch: { assignee: null } } }] }
    ],
    [
      'issues:batchApply',
      { items: [{ update: { expected_assignee: 'other' } }] }
    ]
  ])) {
    assert.equal(
      (
        await call(
          path,
          path === 'issues/job-1' ? 'PATCH' : 'POST',
          token,
          'workspace',
          JSON.stringify(body)
        )
      ).status,
      400
    );
  }
  assert.equal(hits, 0);
  for (const [path, body] of /** @type {const} */ ([
    ['issues', { owner: 'other', acceptance_criteria: 'done' }],
    ['issues:batchClose', { session: 'other' }],
    [
      'issues:batchCreate',
      { items: [{ owner: 'other', acceptance_criteria: 'done' }] }
    ],
    [
      'issues:batchApply',
      {
        items: [
          { create: { owner: 'other', acceptance_criteria: 'done' } },
          { close: { session: 'other' } },
          { update: { patch: { owner: 'other' } } }
        ]
      }
    ]
  ])) {
    const response = await call(
      path,
      'POST',
      token,
      'workspace',
      JSON.stringify(body)
    );
    assert.deepEqual((await response.json()).body, {
      ...JSON.parse(JSON.stringify(body).replaceAll('other', 'desk')),
      actor: 'desk'
    });
  }
  assert.equal(
    (
      await call(
        'issues',
        'POST',
        token,
        'workspace',
        JSON.stringify({
          owner: 'desk',
          metadata: { owner: 'other' },
          acceptance_criteria: 'done'
        })
      )
    ).status,
    200
  );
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
  assert.deepEqual(
    (
      await (
        await call(
          'issues',
          'POST',
          token,
          'workspace',
          '{"actor":"other","title":"t","acceptance_criteria":"done"}'
        )
      ).json()
    ).body,
    { actor: 'desk', title: 't', acceptance_criteria: 'done' }
  );
  const before = hits;
  for (const [path, body, fix] of /** @type {const} */ ([
    ['issues', { title: 't' }, /--acceptance/],
    ['issues', { title: 't', acceptance_criteria: '  ' }, /--acceptance/],
    [
      'issues',
      { title: 't', acceptance_criteria: 'done', priority: 1 },
      /--external-ref/
    ],
    [
      'issues',
      { title: 't', acceptance_criteria: 'done', issue_type: 'bug' },
      /steps to reproduce/
    ],
    ['issues:batchCreate', { items: [{ title: 't' }] }, /--acceptance/],
    [
      'issues:batchApply',
      { items: [{ create: { title: 't' } }] },
      /--acceptance/
    ]
  ])) {
    const response = await call(
      path,
      'POST',
      token,
      'workspace',
      JSON.stringify(body)
    );
    assert.equal(response.status, 422);
    assert.equal(
      response.headers.get('content-type'),
      'application/problem+json; charset=utf-8'
    );
    assert.match((await response.json()).detail, fix);
  }
  assert.equal(hits, before, 'refused creates never reach core');
  for (const body of [
    {
      title: 't',
      acceptance_criteria: 'done',
      priority: 1,
      external_ref: 'sentry:1'
    },
    {
      title: 't',
      acceptance_criteria: 'done',
      issue_type: 'bug',
      description: 'steps'
    }
  ])
    assert.equal(
      (await call('issues', 'POST', token, 'workspace', JSON.stringify(body)))
        .status,
      200
    );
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
  const release = (credential = lease, body = {}) =>
    call(
      'issues/job-1:release',
      'POST',
      credential,
      'workspace',
      JSON.stringify(body)
    );
  assert.equal((await (await release()).json()).body.actor, holder);
  const own = await release(lease, { expected_assignee: holder });
  assert.equal(own.status, 200);
  assert.deepEqual((await own.json()).body, {
    actor: holder,
    expected_assignee: holder
  });
  const other = token + '.shell.' + randomBytes(32).toString('hex');
  assert.equal(
    (await release(other, { expected_assignee: holder })).status,
    400
  );
  assert.equal(
    (await release(token, { expected_assignee: holder })).status,
    400
  );
  for (const body of [
    { expected_assignee: 'desk' },
    { expected_assignee: '' },
    { expected_assignee: null },
    { expected_assignee: holder, Expected_Assignee: 'desk' },
    { expected_assignee: holder, force: true }
  ])
    assert.equal((await release(lease, body)).status, 400);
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
