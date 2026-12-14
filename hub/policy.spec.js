import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadPolicy, refusal } from './policy.js';
import { ToolError, createGateway, invokeTool } from './tools.js';

const on = { require_acceptance: true };
const off = { require_acceptance: false };

test('a missing policy file enforces nothing', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'policy-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  assert.deepEqual(await loadPolicy(join(directory, 'policy.json')), off);
  await writeFile(
    join(directory, 'policy.json'),
    '{"require_acceptance":true}'
  );
  assert.deepEqual(await loadPolicy(join(directory, 'policy.json')), on);
  await writeFile(join(directory, 'policy.json'), '{"unknown":true}');
  await assert.rejects(loadPolicy(join(directory, 'policy.json')));
});

test('acceptance is required on every create envelope when enabled', () => {
  const done = { title: 't', acceptance_criteria: 'done when' };
  const bare = { title: 't' };
  const blank = { title: 't', acceptance_criteria: '  ' };
  assert.equal(refusal(off, 'issues.create', bare), undefined);
  assert.equal(refusal(on, 'issues.create', done), undefined);
  assert.match(refusal(on, 'issues.create', bare) ?? '', /--acceptance/);
  assert.match(refusal(on, 'issues.create', blank) ?? '', /--acceptance/);
  assert.match(
    refusal(on, 'issues.batchCreate', { items: [done, bare] }) ?? '',
    /acceptance/
  );
  assert.equal(
    refusal(on, 'issues.batchCreate', { items: [done, done] }),
    undefined
  );
  assert.match(
    refusal(on, 'issues.batchApply', {
      items: [{ create: done }, { create: bare }]
    }) ?? '',
    /acceptance/
  );
  assert.equal(
    refusal(on, 'issues.batchApply', {
      items: [{ create: done }, { update: { patch: {} } }, { close: {} }]
    }),
    undefined
  );
  assert.equal(refusal(on, 'issues.update', { patch: {} }), undefined);
  assert.equal(
    refusal(on, 'issues.create', { title: 'g', issue_type: 'gate' }),
    undefined
  );
  assert.equal(
    refusal(on, 'issues.create', { title: 'g', await_type: 'human' }),
    undefined
  );
  // bd set-state records each change as a closed event bead under its subject.
  assert.equal(
    refusal(on, 'issues.create', {
      title: 'State change: friction → polling',
      issue_type: 'event',
      status: 'closed'
    }),
    undefined
  );
});

test('the tools gateway refuses a create without acceptance before core', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'policy-'));
  let hits = 0;
  const core = createServer((request, response) => {
    hits++;
    response.setHeader('content-type', 'application/json');
    response.end('{"id":"hub-1"}');
  }).listen(0, '127.0.0.1');
  t.after(async () => {
    core.close();
    await rm(directory, { force: true, recursive: true });
  });
  await once(core, 'listening');
  const address = core.address();
  assert(address && typeof address === 'object');
  await writeFile(join(directory, 'token'), 'internal');
  const policy = join(directory, 'policy.json');
  await writeFile(policy, '{"require_acceptance":true}');
  const gateway = createGateway(
    join(directory, 'token'),
    'workspace',
    address.port,
    policy
  );
  await assert.rejects(
    invokeTool(gateway, 'create', 'desk', { title: 'x' }),
    (error) =>
      error instanceof ToolError &&
      error.status === 400 &&
      /acceptance/.test(error.message)
  );
  assert.equal(hits, 0);
  assert.deepEqual(
    await invokeTool(gateway, 'create', 'desk', {
      title: 'x',
      acceptance_criteria: 'done when'
    }),
    { id: 'hub-1' }
  );
  assert.equal(hits, 1);
  await writeFile(policy, 'not json');
  await assert.rejects(
    invokeTool(gateway, 'create', 'desk', { title: 'x' }),
    (error) => error instanceof ToolError && error.status === 503
  );
});
