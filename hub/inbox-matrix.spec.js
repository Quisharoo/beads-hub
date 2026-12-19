import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { channelContract } from './inbox-contract.js';
import { matrixChannel, matrixConfig } from './inbox-matrix.js';
import { syncInbox } from './inbox.js';

const homeserver = 'https://matrix.example.org';
const token = 'syt_test_token_not_real_aaaaaaaa';
const room = '!room:example.org';
const bot = '@hub-bot:example.org';
const owner = '@owner:example.org';
// Contract identities to Matrix user ids. Only the owner is an approver.
const ids = /** @type {Record<string, string>} */ ({
  owner,
  'someone-else': '@someone-else:example.org'
});

/**
 * The Client-Server API for one room, in memory, behind fetch. A token
 * "t<n>" is the position before the room's n-th event.
 */
function fakeHomeserver() {
  /** @type {{event_id:string, sender:string, type:string, content:any}[]} */
  const events = [];
  /** @type {string[]} */
  const urls = [];
  /** @param {string} sender - @param {any} content */
  const add = (sender, content) => {
    const event_id = `$e${events.length + 1}`;
    events.push({ event_id, sender, type: 'm.room.message', content });
    return event_id;
  };
  /** @type {typeof fetch} */
  const send = async (url, init) => {
    urls.push(String(url));
    const auth = new Headers(init?.headers).get('Authorization');
    if (auth !== `Bearer ${token}`) return new Response('', { status: 401 });
    const u = new URL(String(url));
    assert.equal(u.origin, homeserver);
    const path = u.pathname.replace('/_matrix/client/v3', '');
    const prefix = `/rooms/${encodeURIComponent(room)}`;
    if (path === '/account/whoami') return Response.json({ user_id: bot });
    if (path === '/sync')
      return Response.json({ next_batch: `t${events.length}` });
    if (init?.method === 'PUT' && path.startsWith(`${prefix}/send/`)) {
      const content = JSON.parse(String(init.body));
      return Response.json({ event_id: add(bot, content) });
    }
    if (path === `${prefix}/messages`) {
      assert.equal(u.searchParams.get('dir'), 'f');
      const from = Number(u.searchParams.get('from')?.slice(1));
      const limit = Number(u.searchParams.get('limit'));
      const chunk = events.slice(from, from + limit);
      return Response.json({
        chunk,
        start: `t${from}`,
        ...(chunk.length ? { end: `t${from + chunk.length}` } : {})
      });
    }
    return new Response('', { status: 404 });
  };
  return {
    send,
    events,
    urls,
    /** @param {string} sender - @param {string} ref @param {string} body */
    reply: (sender, ref, body) =>
      add(sender, {
        msgtype: 'm.text',
        body: `> <${bot}> quoted gate\n\n${body}`,
        'm.relates_to': { 'm.in_reply_to': { event_id: ref } }
      }),
    /** @param {string} sender - @param {string} ref @param {string} body */
    thread: (sender, ref, body) =>
      add(sender, {
        msgtype: 'm.text',
        body,
        'm.relates_to': { rel_type: 'm.thread', event_id: ref }
      })
  };
}

/** @param {string} stateDir - @param {string[]} [approvers] */
function matrixHarness(stateDir, approvers = [owner]) {
  const api = fakeHomeserver();
  const config = { homeserver, token, room, approvers: new Set(approvers) };
  const gates = () =>
    api.events.filter(
      (e) => e.sender === bot && e.content.msgtype === 'm.text'
    );
  const notes = (/** @type {string} */ ref) =>
    api.events.filter(
      (e) =>
        e.sender === bot &&
        e.content.msgtype === 'm.notice' &&
        e.content['m.relates_to']?.['m.in_reply_to']?.event_id === ref
    );
  return {
    api,
    channel: () => matrixChannel(config, stateDir, api.send),
    /** @param {string} ref - @param {string} by @param {{declined?:boolean}} [o] */
    close(ref, by, o = {}) {
      const body = api.events.find((e) => e.event_id === ref)?.content.body;
      const last = [...body.matchAll(/^(\d+)\. /gm)].at(-1)?.[1];
      api.reply(ids[by], ref, o.declined ? String(last) : '1');
    },
    /** @param {string} ref - @param {string} sender @param {string} text */
    reply(ref, sender, text) {
      api.reply(ids[sender], ref, text);
    },
    isOpen: (/** @type {string} */ ref) => notes(ref).length === 0,
    posted: () => gates().length,
    latest: () => String(gates().at(-1)?.event_id)
  };
}

/** @param {import('node:test').TestContext} t */
async function dir(t) {
  const directory = await mkdtemp(join(tmpdir(), 'matrix-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const decision = JSON.stringify({
  kind: 'decision',
  authority: 'taste',
  question: 'Which name should the release use',
  why: 'The name is public once shipped.',
  you_do: 'nothing, just decide',
  options: [
    { label: 'Briar', outcome: 'Ship as Briar.' },
    { label: 'Aster', outcome: 'Ship as Aster.', recommended: true }
  ]
});

test('the Matrix channel keeps the decision channel contract', async (t) => {
  const stateDir = join(await dir(t), 'matrix');
  await channelContract(async () => matrixHarness(stateDir));
});

test('a decision numbers its options, recommended first; a thread reply answers', async (t) => {
  const directory = await dir(t);
  const h = matrixHarness(join(directory, 'matrix'));
  /** @type {string[]} */
  const reasons = [];
  const sync = () =>
    syncInbox({
      channels: [h.channel()],
      open: [{ id: 'hub-m1', description: decision }],
      stateFile: join(directory, 'inbox.json'),
      resolve: async (_id, reason) => {
        reasons.push(reason);
      }
    });
  await sync();
  const gate = h.api.events[0];
  assert.match(
    gate.content.body,
    /1\. Aster \(recommended\): Ship as Aster\.\n2\. Briar: Ship as Briar\.\n3\. None of these/
  );
  assert.match(gate.content.body, /Beads gate: hub-m1/);
  h.api.thread(owner, gate.event_id, '2');
  await sync();
  assert.deepEqual(reasons, [
    'Owner chose: Briar. Ship as Briar. (answered by @owner:example.org)'
  ]);
  assert.ok(!h.isOpen(gate.event_id), 'a note marks it answered');
});

test('non-approvers and the bot itself never answer', async (t) => {
  // The bot is listed as an approver here, and still can't answer.
  const h = matrixHarness(await dir(t), [owner, bot]);
  const channel = h.channel();
  const ref = await channel.open('g1', undefined, 'Approve?');
  h.api.reply(ids['someone-else'], ref, '1');
  h.api.reply(bot, ref, '1');
  h.api.thread('@stranger:example.org', ref, 'Ship it');
  assert.equal((await channel.read(ref)).closed, false);
  assert.ok(h.isOpen(ref));
  h.api.reply(owner, ref, 'Later');
  const answer = await h.channel().read(ref);
  assert.equal(answer.by, owner);
  assert.deepEqual(answer.replies, [{ sender: owner, text: 'Later' }]);
});

test('the read position and answers survive a restart', async (t) => {
  const directory = await dir(t);
  const stateDir = join(directory, 'matrix');
  const h = matrixHarness(stateDir);
  const open = [
    { id: 'hub-m2', description: 'Reason: ship it? Recommend: yes' }
  ];
  const stateFile = join(directory, 'inbox.json');
  await syncInbox({ channels: [h.channel()], open, stateFile });
  h.api.reply(owner, h.latest(), '1');
  await assert.rejects(
    syncInbox({
      channels: [h.channel()],
      open,
      stateFile,
      resolve: async () => {
        throw new Error('bdh down');
      }
    })
  );
  const saved = JSON.parse(
    await readFile(join(stateDir, 'state.json'), 'utf8')
  );
  assert.equal(saved.since, `t${h.api.events.length - 1}`, 'position advanced');
  /** @type {string[]} */
  const resolved = [];
  await syncInbox({
    channels: [h.channel()],
    open,
    stateFile,
    resolve: async (id) => {
      resolved.push(id);
    }
  });
  assert.deepEqual(resolved, ['hub-m2'], 'the answer was on disk');
  assert.equal((await stat(join(stateDir, 'state.json'))).mode & 0o777, 0o600);
});

test('Matrix errors and URLs never include the access token', async (t) => {
  const directory = await dir(t);
  const h = matrixHarness(join(directory, 'ok'));
  await h.channel().open('g1', undefined, 'Approve?');
  await h.channel().notify?.('hello');
  assert.ok(h.api.urls.length > 0);
  for (const url of h.api.urls) assert.ok(!url.includes(token));
  const channel = matrixChannel(
    { homeserver, token, room, approvers: new Set([owner]) },
    join(directory, 'matrix'),
    async () => new Response(token, { status: 502 })
  );
  await assert.rejects(channel.open('hub-m3', undefined, 'Approve?'), (e) => {
    assert.ok(e instanceof Error);
    assert.ok(!e.message.includes(token));
    return /Matrix refused sync: 502/.test(e.message);
  });
});

test('matrix.env: absent is unset, malformed is refused', async (t) => {
  const directory = await dir(t);
  assert.equal(await matrixConfig(directory), null);
  const env = (/** @type {string} */ approvers) =>
    writeFile(
      join(directory, 'matrix.env'),
      `MATRIX_HOMESERVER=${homeserver}/\nMATRIX_ACCESS_TOKEN=${token}\nMATRIX_ROOM_ID=${room}\n${approvers}`
    );
  await env(`MATRIX_APPROVERS=${owner}, @other:example.org\n`);
  const config = await matrixConfig(directory);
  assert.equal(config?.homeserver, homeserver);
  assert.deepEqual(
    [...(config?.approvers ?? [])],
    [owner, '@other:example.org']
  );
  await env('');
  await assert.rejects(matrixConfig(directory), /MATRIX_APPROVERS/);
  await env('MATRIX_APPROVERS=owner\n');
  await assert.rejects(matrixConfig(directory));
  await writeFile(
    join(directory, 'matrix.env'),
    `MATRIX_HOMESERVER=http://matrix.example.org\nMATRIX_ACCESS_TOKEN=${token}\nMATRIX_ROOM_ID=${room}\nMATRIX_APPROVERS=${owner}\n`
  );
  await assert.rejects(matrixConfig(directory));
});

/**
 * A throwaway root and a leaf for 127.0.0.1, as a homelab CA would issue.
 *
 * @param {string} directory
 */
async function throwawayCa(directory) {
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];
  /** @param {string[]} args */
  const openssl = (args) => {
    const result = spawnSync('openssl', args, {
      cwd: directory,
      encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
  };
  openssl([
    'req',
    '-x509',
    ...ec,
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
    '-days',
    '2',
    '-subj',
    '/CN=Example Homelab Root',
    '-addext',
    'basicConstraints=critical,CA:true',
    '-addext',
    'keyUsage=critical,keyCertSign'
  ]);
  openssl([
    'req',
    ...ec,
    '-keyout',
    'leaf.key',
    '-out',
    'leaf.csr',
    '-subj',
    '/CN=127.0.0.1'
  ]);
  await writeFile(
    join(directory, 'ext'),
    'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n'
  );
  openssl([
    'x509',
    '-req',
    '-in',
    'leaf.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-out',
    'leaf.pem',
    '-days',
    '2',
    '-extfile',
    'ext'
  ]);
}

test('MATRIX_CA_FILE trusts a private CA for that homeserver only', async (t) => {
  if (spawnSync('openssl', ['version']).status !== 0) {
    t.skip('openssl is needed to issue a test certificate');
    return;
  }
  const directory = await dir(t);
  await throwawayCa(directory);
  /** @type {string[]} */
  const seen = [];
  const server = createServer(
    {
      key: await readFile(join(directory, 'leaf.key')),
      cert: await readFile(join(directory, 'leaf.pem'))
    },
    (request, response) => {
      seen.push(`${request.method} ${request.headers.authorization}`);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ event_id: '$notice' }));
    }
  ).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = /** @type {import('node:net').AddressInfo} */ (
    server.address()
  );
  const local = `https://127.0.0.1:${address.port}`;
  const env = (/** @type {string} */ extra) =>
    writeFile(
      join(directory, 'matrix.env'),
      `MATRIX_HOMESERVER=${local}\nMATRIX_ACCESS_TOKEN=${token}\nMATRIX_ROOM_ID=${room}\nMATRIX_APPROVERS=${owner}\n${extra}`
    );
  const notify = async () => {
    const config = await matrixConfig(directory);
    assert.ok(config);
    return matrixChannel(config, join(directory, 'state')).notify?.('hello');
  };

  await env('');
  await assert.rejects(notify(), 'a private CA is not trusted by default');
  assert.deepEqual(seen, []);

  await env(`MATRIX_CA_FILE=${join(directory, 'ca.pem')}\n`);
  await notify();
  assert.deepEqual(seen, [`PUT Bearer ${token}`]);
  // Nothing global changed: the process's own fetch still refuses it.
  await assert.rejects(fetch(local));

  await env('MATRIX_CA_FILE=ca.pem\n');
  await assert.rejects(matrixConfig(directory), /absolute path/);
  await env(`MATRIX_CA_FILE=${join(directory, 'ext')}\n`);
  await assert.rejects(matrixConfig(directory), /no PEM certificate/);
});
