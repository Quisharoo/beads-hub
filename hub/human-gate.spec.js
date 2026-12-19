import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseGate, renderGate } from './human-gate.js';
import { resolveWithBdh } from './inbox.js';
import { refusal } from './policy.js';

const task = {
  kind: 'task',
  what: 'Sign in.',
  when_where: 'On your laptop, about 2 minutes',
  steps: ['Open Settings.', 'Choose Sign in.'],
  done_when: 'Your name appears.'
};
const decision = {
  kind: 'decision',
  authority: 'money',
  question: 'Renew?',
  why: 'Access ends tomorrow.',
  you_do: 'nothing, just decide',
  options: [
    { label: 'Stop', outcome: 'Access ends.', recommended: true },
    { label: 'Renew', outcome: 'We pay €10.' }
  ]
};

/** @param {unknown} ask */
const issue = (ask) => ({
  issue_type: 'gate',
  await_type: 'human',
  description: 'Ad-hoc gate blocking hub-x\n\nReason: ' + JSON.stringify(ask)
});
/** @param {unknown} ask */
const reject = (ask) =>
  refusal({ require_acceptance: false }, 'issues.create', issue(ask)) ?? '';

test('every required field is named, even with optional acceptance policy off', () => {
  for (const ask of [task, decision]) {
    assert.equal(reject(ask), '');
    for (const key of Object.keys(ask)) {
      assert.ok(reject({ ...ask, [key]: undefined }).includes(key), key);
    }
    assert.match(reject({ ...ask, on_close: 'ignore' }), /on_close/);
  }
  assert.match(
    reject({ ...decision, authority: 'sequencing' }),
    /Decide ordering.*task/
  );
  assert.match(
    reject({ ...decision, question: 'Read hub-a1b?' }),
    /question .*found hub-a1b/
  );
  assert.match(
    reject({ ...decision, question: 'Read hub-segw.29?' }),
    /found hub-segw\.29/
  );
  assert.match(
    reject({ ...decision, question: 'Read https://x.test/a?' }),
    /found https:\/\/x\.test\/a/
  );
  assert.match(
    reject({ ...decision, question: 'Read it. Then go?' }),
    /found a second sentence/
  );
  // hub-eppjh: an ordinary hyphenated word is not a bead ID.
  assert.equal(
    parseGate(
      'Ad-hoc gate blocking hub-x\n\nReason: ' +
        JSON.stringify({ ...decision, question: 'Give hel a hub-only bot?' })
    ).error,
    undefined
  );
  assert.match(
    reject({
      ...decision,
      options: decision.options.map((c) => ({ ...c, outcome: '' }))
    }),
    /outcome/
  );
  for (const recommended of [true, false])
    assert.match(
      reject({
        ...decision,
        options: decision.options.map((c) => ({ ...c, recommended }))
      }),
      /exactly one/
    );
  assert.match(reject({ ...task, options: decision.options }), /options/);
  assert.match(reject({ ...task, steps: [' '] }), /steps/);
  const bad = issue('free text');
  assert.match(
    refusal({ require_acceptance: true }, 'issues.batchCreate', {
      items: [bad]
    }) ?? '',
    /kind|object/i
  );
  assert.match(
    refusal({ require_acceptance: true }, 'issues.batchApply', {
      items: [{ create: bad }]
    }) ?? '',
    /kind|object/i
  );
});

test('phone templates put the action first and evidence last', () => {
  for (const input of [task, decision]) {
    const ask = parseGate(
      issue({ ...input, details: ['hub-reference'] }).description
    ).data;
    assert.ok(ask);
    const { title, body, answer } = renderGate('hub-x', ask);
    assert.ok(body.startsWith(title));
    assert.ok(
      body.endsWith(
        '### Details\n\nhub-reference\n\nWaiting work: `hub-x`\n\nBeads gate: `hub-x`'
      )
    );
    if (ask.kind === 'task') {
      assert.match(
        body,
        /laptop.*1\. Open Settings\.\n2\. Choose Sign in\..*Done when.*Your name appears.*Close when done/s
      );
      assert.doesNotMatch(body, /recommended|Options/);
      assert.match(answer, /Verify.*Your name appears/);
    } else {
      assert.match(
        body,
        /Why.*Access ends tomorrow.*Just decide.*Stop \(recommended\).*Access ends.*Renew.*pay €10.*Close without commenting to choose “Stop”/s
      );
      assert.match(answer, /Stop.*Access ends/);
    }
  }
});

test('queue the verification before unblocking and leave the gate open on dispatch failure', async () => {
  /** @type {string[][]} */
  const calls = [];
  const stdout = JSON.stringify([
    {
      dependents: [
        { id: 'hub-work', dependency_type: 'blocks' },
        { id: 'hub-other', dependency_type: 'related' }
      ]
    }
  ]);
  const reason = 'Verify in the system';
  await resolveWithBdh('hub-g', reason, async (...args) => {
    calls.push(args);
    return {
      stdout: args[0] === 'list' ? JSON.stringify([{ id: 'hub-work' }]) : stdout
    };
  });
  assert.deepEqual(calls.slice(2), [
    [
      'update',
      'hub-work',
      '--add-label',
      'dispatch',
      '--append-notes',
      'Inbox hub-g: ' + reason
    ],
    ['gate', 'resolve', 'hub-g', '--reason', reason]
  ]);
  await assert.rejects(
    resolveWithBdh('hub-g', reason, async (...args) => {
      if (args[0] === 'update') throw new Error('dispatch unavailable');
      assert.ok(['list', 'show'].includes(args[0]));
      return {
        stdout:
          args[0] === 'list' ? JSON.stringify([{ id: 'hub-work' }]) : stdout
      };
    }),
    /dispatch unavailable/
  );
});

test('long owner answers reach the task intact and fit the gate reason limit', async () => {
  for (const reason of ['x'.repeat(255), 'x'.repeat(301), '🙂'.repeat(301)]) {
    /** @type {string[][]} */
    const calls = [];
    await resolveWithBdh('hub-g', reason, async (...args) => {
      calls.push(args);
      if (args[0] === 'list')
        return { stdout: JSON.stringify([{ id: 'hub-work' }]) };
      return {
        stdout: JSON.stringify([
          { dependents: [{ id: 'hub-work', dependency_type: 'blocks' }] }
        ])
      };
    });
    assert.equal(calls[2].at(-1), 'Inbox hub-g: ' + reason);
    const summary = calls[3].at(-1) ?? '';
    assert.ok(Array.from(summary).length <= 255);
    if (reason.length === 255) assert.equal(summary, reason);
    else assert.match(summary, /task notes/);
  }
});

test('one owner: external follow-up records the issue, never dispatch or a stale approval', async () => {
  const receipt = 'Closed at 09:00. Check issue 17 before acting.';
  /** @type {string[][]} */
  const writes = [];
  /** @type {{id:string, metadata?:{inbox_follow_up:string}}[]} */
  const tasks = [{ id: 'hub-other' }];
  /** @param {string[]} args */
  async function run(...args) {
    if (args[0] === 'show')
      return {
        stdout: JSON.stringify([
          {
            dependents: ['hub-release', 'hub-other'].map((id) => ({
              id,
              dependency_type: 'blocks'
            }))
          }
        ])
      };
    if (args[0] === 'list') return { stdout: JSON.stringify(tasks) };
    writes.push(args);
    return { stdout: '' };
  }
  await assert.rejects(
    resolveWithBdh('hub-g', 'Release', run, receipt),
    /Missing inbox follow-up/
  );
  assert.deepEqual(writes, []);
  tasks.push({ id: 'hub-release', metadata: { inbox_follow_up: 'external' } });
  await resolveWithBdh('hub-g', 'Release', run, receipt);
  assert.deepEqual(writes, [
    ['update', 'hub-release', '--append-notes', 'Inbox hub-g: ' + receipt],
    [
      'update',
      'hub-other',
      '--add-label',
      'dispatch',
      '--append-notes',
      'Inbox hub-g: Release'
    ],
    ['gate', 'resolve', 'hub-g', '--reason', receipt]
  ]);
});

test('a settling outcome closes the waiting work without dispatch', async () => {
  /** @type {string[][]} */
  const writes = [];
  /** @param {string[]} args */
  async function run(...args) {
    if (args[0] === 'show')
      return {
        stdout: JSON.stringify([
          {
            dependents: ['hub-old', 'hub-release'].map((id) => ({
              id,
              dependency_type: 'blocks'
            }))
          }
        ])
      };
    if (args[0] === 'list')
      return {
        stdout: JSON.stringify([
          { id: 'hub-old' },
          { id: 'hub-release', metadata: { inbox_follow_up: 'external' } }
        ])
      };
    writes.push(args);
    return { stdout: '' };
  }
  const link = 'https://github.com/owner/inbox/issues/5';
  await resolveWithBdh('hub-g', 'Superseded', run, 'Check issue 5.', {
    close: 'superseded',
    link
  });
  assert.deepEqual(writes, [
    [
      'close',
      'hub-old',
      '--force',
      '--reason',
      `Superseded by owner decision ${link} (gate hub-g)`
    ],
    ['update', 'hub-release', '--append-notes', 'Inbox hub-g: Check issue 5.'],
    ['gate', 'resolve', 'hub-g', '--reason', 'Check issue 5.']
  ]);
  assert.ok(!writes.flat().includes('dispatch'));
});
