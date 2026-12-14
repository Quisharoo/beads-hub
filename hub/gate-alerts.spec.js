import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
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

test('with the inbox set up, each gate becomes one assigned issue and closing it answers the gate', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gates-inbox-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'gateway-token'), 'token\n');
  await writeFile(join(directory, 'ntfy-topic'), 'a'.repeat(48));
  await writeFile(
    join(directory, 'inbox-app.env'),
    'INBOX_APP_ID=42\nINBOX_REPO=owner/inbox\n'
  );
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await writeFile(
    join(directory, 'inbox-app.pem'),
    privateKey.export({ type: 'pkcs1', format: 'pem' })
  );
  /** @type {{id:string,status:string,await_type:string,description?:string}[]} */
  let items = [];
  /** @type {{state:string, comments:{body:string,user:{type:string}}[]}[]} */
  const issues = [];
  /** @type {string[]} */
  const calls = [];
  /** @type {[string,string][]} */
  const resolved = [];
  const run = () =>
    gateAlerts({
      directory,
      seenFile: join(directory, 'seen.json'),
      adminUrl: 'https://hub.example.test:10000/admin',
      resolve: async (id, reason) => {
        resolved.push([id, reason]);
      },
      send: async (url, options) => {
        const u = String(url);
        const method = options?.method ?? 'GET';
        if (u.startsWith('https://ntfy.sh/')) throw new Error('ntfy used');
        if (!u.startsWith('https://api.github.com/'))
          return Response.json({ has_more: false, items });
        const path = u.slice('https://api.github.com'.length);
        calls.push(method + ' ' + path);
        if (path === '/repos/owner/inbox/installation') {
          assert.match(
            String(
              options?.headers &&
                /** @type {any} */ (options.headers).Authorization
            ),
            /^Bearer ey/
          );
          return Response.json({ id: 7 });
        }
        if (path === '/app/installations/7/access_tokens') {
          assert.deepEqual(JSON.parse(String(options?.body)), {
            repositories: ['inbox'],
            permissions: { issues: 'write' }
          });
          return Response.json({ token: 'ghs_test' });
        }
        const match = path.match(
          /^\/repos\/owner\/inbox\/issues(?:\/(\d+))?(\/comments)?/
        );
        assert.ok(match, path);
        if (method === 'POST') {
          const body = JSON.parse(String(options?.body));
          assert.deepEqual(body.assignees, ['owner']);
          assert.match(body.title, /^approval: deploy/);
          assert.match(body.body, /Beads gate: `hub-g\d`/);
          issues.push({ state: 'open', comments: [] });
          return Response.json({ number: issues.length });
        }
        const issue = issues[Number(match[1]) - 1];
        if (match[2]) return Response.json(issue.comments);
        if (method === 'PATCH') issue.state = 'closed';
        return Response.json({ state: issue.state });
      }
    });
  const gate = {
    id: 'hub-g1',
    status: 'open',
    await_type: 'human',
    description:
      'Ad-hoc gate blocking hub-x\n\nReason: approval: deploy abc. Recommend: approve'
  };

  assert.equal(await run(), 0, 'nothing open, no GitHub calls');
  assert.deepEqual(calls, []);
  items = [gate];
  assert.equal(await run(), 1, 'opens one issue');
  assert.equal(await run(), 0, 'no second issue while it stays open');
  assert.equal(issues.length, 1);
  issues[0].state = 'closed';
  await run();
  assert.deepEqual(resolved, [
    [
      'hub-g1',
      'Accepted the recommendation (inbox issue closed without a comment).'
    ]
  ]);

  // A comment answers differently; bot comments are not answers.
  items = [{ ...gate, id: 'hub-g2' }];
  assert.equal(await run(), 1);
  issues[1].comments.push(
    { body: 'Hold until Monday', user: { type: 'User' } },
    { body: 'automated note', user: { type: 'Bot' } }
  );
  issues[1].state = 'closed';
  await run();
  assert.deepEqual(resolved.at(-1), [
    'hub-g2',
    'Owner answered: Hold until Monday'
  ]);

  // Answered in Beads instead: the issue closes itself.
  items = [{ ...gate, id: 'hub-g3' }];
  await run();
  items = [];
  await run();
  assert.equal(issues[2].state, 'closed');
  assert.equal(resolved.length, 2);
});
