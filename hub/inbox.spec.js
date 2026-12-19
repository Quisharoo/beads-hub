import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inboxApprovers } from './inbox-approvers.js';
import { channelContract } from './inbox-contract.js';
import { githubChannel } from './inbox-github.js';
import { syncInbox } from './inbox.js';

/**
 * A channel with buttons, kept in memory: the shape a chat adapter takes.
 *
 * @param {string} owner
 */
function memoryHarness(owner) {
  /** @type {{open:boolean, reading:import('./inbox.js').Reading}[]} */
  const messages = [];
  const at = (/** @type {string} */ ref) => messages[Number(ref) - 1];
  return {
    channel: () => ({
      name: 'memory',
      approvers: inboxApprovers(owner),
      async open() {
        messages.push({
          open: true,
          reading: { closed: false, link: 'memory://' + (messages.length + 1) }
        });
        return String(messages.length);
      },
      async read(/** @type {string} */ ref) {
        return at(ref).reading;
      },
      async reopen(/** @type {string} */ ref) {
        at(ref).reading = { closed: false, link: at(ref).reading.link };
        at(ref).open = true;
      },
      async retire(/** @type {string} */ ref) {
        at(ref).open = false;
      }
    }),
    /** @param {string} ref - @param {string} by @param {{declined?:boolean,choice?:string}} [o] */
    close(ref, by, o = {}) {
      const m = at(ref);
      m.open = false;
      m.reading = {
        ...m.reading,
        closed: true,
        by,
        at: '2026-12-18T09:00:00Z',
        ...o
      };
    },
    /** @param {string} ref - @param {string} sender @param {string} text */
    reply(ref, sender, text) {
      const m = at(ref);
      m.reading = {
        ...m.reading,
        replies: [...(m.reading.replies ?? []), { sender, text }]
      };
    },
    isOpen: (/** @type {string} */ ref) => at(ref).open,
    posted: () => messages.length
  };
}

/** GitHub's issue API, in memory, behind fetch. */
function githubHarness() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  /** @type {{state:string, state_reason?:string, closed_by?:string, comments:{body:string,user:{login:string}}[]}[]} */
  const issues = [];
  /** @type {typeof fetch} */
  const send = async (url, options) => {
    const path = String(url).slice('https://api.github.com'.length);
    const method = options?.method ?? 'GET';
    if (path.endsWith('/installation')) return Response.json({ id: 7 });
    if (path.endsWith('/access_tokens')) return Response.json({ token: 't' });
    const m = path.match(
      /^\/repos\/owner\/inbox\/issues(?:\/(\d+))?(\/comments)?/
    );
    assert.ok(m, path);
    if (method === 'POST') {
      issues.push({ state: 'open', comments: [] });
      return Response.json({ number: issues.length });
    }
    const issue = issues[Number(m[1]) - 1];
    if (m[2]) return Response.json(issue.comments);
    if (method === 'PATCH') {
      const patch = JSON.parse(String(options?.body));
      issue.state = patch.state;
      if (patch.state === 'closed') issue.closed_by = 'inbox-app[bot]';
      else delete issue.state_reason;
    }
    return Response.json({
      state: issue.state,
      state_reason: issue.state_reason ?? null,
      closed_at: issue.state === 'closed' ? '2026-12-18T09:00:00Z' : null,
      closed_by: issue.closed_by ? { login: issue.closed_by } : null
    });
  };
  const config = {
    appId: '42',
    owner: 'owner',
    repo: 'inbox',
    approvers: inboxApprovers('Owner'),
    key: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()
  };
  const channel = () => githubChannel(config, send);
  const at = (/** @type {string} */ ref) => issues[Number(ref) - 1];
  return {
    channel,
    /** @param {string} ref - @param {string} by @param {{declined?:boolean}} [o] */
    close(ref, by, o = {}) {
      Object.assign(at(ref), {
        state: 'closed',
        closed_by: by,
        state_reason: o.declined ? 'not_planned' : 'completed'
      });
    },
    /** @param {string} ref - @param {string} sender @param {string} text */
    reply(ref, sender, text) {
      at(ref).comments.push({ body: text, user: { login: sender } });
    },
    isOpen: (/** @type {string} */ ref) => at(ref).state === 'open',
    posted: () => issues.length
  };
}

test('the GitHub channel keeps the decision channel contract', () =>
  channelContract(async () => githubHarness()));

test('an in-memory channel keeps the decision channel contract', () =>
  channelContract(async () => memoryHarness('owner')));

test('a picked option is the answer; the recommended pick reads as acceptance', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inbox-choice-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = memoryHarness('owner');
  const description = JSON.stringify({
    kind: 'decision',
    authority: 'taste',
    question: 'Which name should the release use',
    why: 'The name is public once shipped.',
    you_do: 'nothing, just decide',
    options: [
      { label: 'Aster', outcome: 'Ship as Aster.', recommended: true },
      { label: 'Briar', outcome: 'Ship as Briar.' }
    ]
  });
  /** @type {string[]} */
  const reasons = [];
  const sync = (/** @type {{id:string,description:string}[]} */ open) =>
    syncInbox({
      channels: [h.channel()],
      open,
      stateFile: join(directory, 'inbox.json'),
      resolve: async (_id, reason) => {
        reasons.push(reason);
      }
    });
  await sync([{ id: 'g1', description }]);
  h.close('1', 'owner', { choice: 'Briar' });
  await sync([{ id: 'g1', description }]);
  assert.deepEqual(reasons, [
    'Owner chose: Briar. Ship as Briar. (answered by owner)'
  ]);
});

test('state from before channels existed still resolves through GitHub', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inbox-legacy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stateFile = join(directory, 'inbox.json');
  await writeFile(stateFile, JSON.stringify({ g1: 1 }));
  const h = githubHarness();
  await h.channel().open('g1', undefined, 'Old ask');
  h.close('1', 'owner');
  /** @type {string[]} */
  const ids = [];
  await syncInbox({
    channels: [h.channel()],
    open: [{ id: 'g1', description: 'Old ask' }],
    stateFile,
    resolve: async (id) => {
      ids.push(id);
    }
  });
  assert.deepEqual(ids, ['g1']);
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')), {});
});

test('a superseded pick closes the waiting work; a comment still dispatches', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'inbox-outcome-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = memoryHarness('owner');
  const description = JSON.stringify({
    kind: 'decision',
    authority: 'taste',
    question: 'Is the old export task still needed',
    why: 'The owner already chose the new export.',
    you_do: 'nothing, just decide',
    options: [
      {
        label: 'Superseded',
        outcome: 'Close it.',
        recommended: true,
        close: 'superseded'
      },
      { label: 'Still needed', outcome: 'Keep working on it.' }
    ]
  });
  /** @type {[string, unknown][]} */
  const outcomes = [];
  const sync = (/** @type {{id:string,description:string}[]} */ open) =>
    syncInbox({
      channels: [h.channel()],
      open,
      stateFile: join(directory, 'inbox.json'),
      resolve: async (id, _reason, _receipt, outcome) => {
        outcomes.push([id, outcome]);
      }
    });
  const gates = ['g1', 'g2', 'g3'].map((id) => ({ id, description }));
  await sync(gates);
  h.close('1', 'owner');
  h.reply('2', 'owner', 'Keep it, but later');
  h.close('2', 'owner');
  h.close('3', 'owner', { choice: 'Still needed' });
  await sync(gates);
  assert.deepEqual(outcomes, [
    ['g1', { close: 'superseded', link: 'memory://1' }],
    ['g2', undefined],
    ['g3', undefined]
  ]);
});
