import assert from 'node:assert/strict';
import test from 'node:test';
import { hashToken, openStore, parseSimpleToml } from './store.js';

test('openStore supports atomic claims, lease expiry, reclaim, and optimistic concurrency', (t) => {
  let clock = 1_700_000_000_000;
  /** @type {string[]} */
  const events = [];
  const store = openStore(':memory:', {
    now: () => clock,
    leaseMs: 1000,
    onEvent: (event) => events.push(`${event.type}:${event.id}:${event.actor}`)
  });
  t.after(() => store.close());

  const issue = store.createIssue(
    'work',
    {
      title: 'Fix login race',
      acceptance_criteria: 'Two concurrent claims return 409 for the second',
      priority: 1,
      labels: ['app', 'repo:dibs']
    },
    'claude'
  );
  assert.equal(issue.status, 'open');
  assert.equal(issue.revision, '1');
  assert.deepEqual(issue.labels, ['app', 'repo:dibs']);

  // Claim succeeds for first agent, fails 409 for second.
  const claimed = store.claimIssue('work', issue.id, 'claude');
  assert.equal(claimed.status, 'in_progress');
  assert.equal(claimed.assignee, 'claude');
  assert.throws(
    () => store.claimIssue('work', issue.id, 'codex'),
    (err) => err instanceof Error && 'status' in err && err.status === 409
  );

  // Other agent cannot release without release grant.
  assert.throws(
    () => store.releaseIssue('work', issue.id, 'codex'),
    (err) => err instanceof Error && 'status' in err && err.status === 409
  );
  assert.throws(
    () =>
      store.releaseIssue('work', issue.id, 'codex', {
        expected_assignee: 'claude'
      }),
    (err) => err instanceof Error && 'status' in err && err.status === 403
  );

  // Heartbeat extends lease for holder only.
  clock += 500;
  const renewed = store.heartbeatIssue('work', issue.id, 'claude');
  assert.equal(renewed.lease_expires_at, clock + 1000);
  assert.throws(
    () => store.heartbeatIssue('work', issue.id, 'codex'),
    (err) => err instanceof Error && 'status' in err && err.status === 409
  );

  // Stale expected_version fails with 409; fresh revision succeeds.
  assert.throws(
    () =>
      store.updateIssue('work', issue.id, { title: 'Stale' }, 'claude', {
        expected_version: '1'
      }),
    (err) => err instanceof Error && 'status' in err && err.status === 409
  );
  const updated = store.updateIssue(
    'work',
    issue.id,
    { title: 'Fix login race cleanly', add_labels: ['urgent'] },
    'claude',
    { expected_version: renewed.revision }
  );
  assert.equal(updated.title, 'Fix login race cleanly');
  assert.ok(updated.labels.includes('urgent'));

  // Expire lease -> reclaimExpired reverts to open & another agent can claim.
  clock += 1500;
  const reclaimed = store.reclaimExpired();
  assert.equal(reclaimed.length, 1);
  assert.equal(reclaimed[0].id, issue.id);
  const claimedByCodex = store.claimIssue('work', issue.id, 'codex');
  assert.equal(claimedByCodex.assignee, 'codex');

  // Close & verify events recorded.
  const closed = store.closeIssue('work', issue.id, 'codex', {
    reason: 'Merged PR #1'
  });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.close_reason, 'Merged PR #1');
  assert.ok(events.includes(`issue.created:${issue.id}:claude`));
  assert.ok(events.includes(`issue.claimed:${issue.id}:claude`));
  assert.ok(events.includes(`issue.released:${issue.id}:reclaim`));
  assert.ok(events.includes(`issue.closed:${issue.id}:codex`));
});

test('dependencies block ready/close, detect cycles, and unblock automatically when closed', (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());

  const a = store.createIssue('work', { title: 'Task A', priority: 1 }, 'dev');
  const b = store.createIssue('work', { title: 'Task B', priority: 0 }, 'dev');
  store.addDependency('work', b.id, a.id, 'blocks');

  // Cycle A -> B when B -> A exists must be rejected.
  assert.throws(
    () => store.addDependency('work', a.id, b.id, 'blocks'),
    /cycle/i
  );

  // Ready list hides blocked B even though B is higher priority.
  const readyBefore = store.readyIssues('work');
  assert.deepEqual(
    readyBefore.items.map((i) => i.id),
    [a.id]
  );

  // Closing B while A is open fails unless force: true.
  assert.throws(() => store.closeIssue('work', b.id, 'dev'), /blocked/i);

  // Closing A unblocks B; claimNext immediately claims B.
  store.closeIssue('work', a.id, 'dev', { reason: 'done' });
  const next = store.claimNext('work', 'codex');
  assert.equal(next?.id, b.id);
  assert.equal(next?.assignee, 'codex');
});

test('indexed spaces scale beyond 100 spaces in one SQLite DB with strict isolation', (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());

  for (let i = 0; i < 120; i++) {
    store.createSpace({ id: `team-${i}`, prefix: `t${i}` });
  }
  assert.equal(store.listSpaces().length, 121); // work + 120 spaces

  const first = store.createIssue('team-0', { title: 'Team 0 task' }, 'a');
  const second = store.createIssue('team-99', { title: 'Team 99 task' }, 'b');

  assert.deepEqual(
    store.listIssues('team-0').items.map((i) => i.id),
    [first.id]
  );
  assert.deepEqual(
    store.listIssues('team-99').items.map((i) => i.id),
    [second.id]
  );
  assert.equal(store.listIssues('work').items.length, 0);
});

test('write policy, human gate validation, O(1) identity auth, export/import, and dibs.toml work end to end', (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());

  store.applyToml(`
    [policy]
    require_acceptance = true
    projects = ["repo:*", "personal"]

    [channels]
    default = "telegram"

    [spaces.house]
    prefix = "house"
    tools = ["list", "show", "ready", "create", "close"]
  `);

  assert.equal(store.getSpace('work').policy.require_acceptance, true);
  assert.deepEqual(store.getConfig('channels'), { default: 'telegram' });
  assert.equal(store.getSpace('house').prefix, 'house');

  // Policy refuses create without acceptance or project label.
  assert.throws(
    () => store.createIssue('work', { title: 'No acceptance' }, 'agent'),
    /acceptance/i
  );
  assert.throws(
    () =>
      store.createIssue(
        'work',
        { title: 'No project', acceptance_criteria: 'Done' },
        'agent'
      ),
    /Name the project/i
  );

  const valid = store.createIssue(
    'work',
    {
      title: 'Valid work item',
      acceptance_criteria: 'Tests pass',
      labels: ['ops', 'repo:dibs']
    },
    'agent'
  );
  store.addComment('work', valid.id, 'agent', 'Started investigation');

  // O(1) identity auth, rotation, and revocation.
  const tok1 = '1'.repeat(64);
  const tok2 = '2'.repeat(64);
  store.upsertIdentity({ actor: 'laptop', tokenSha256: hashToken(tok1) });
  assert.equal(store.authenticateToken(tok1)?.actor, 'laptop');
  store.upsertIdentity({ actor: 'laptop', tokenSha256: hashToken(tok2) });
  assert.equal(store.authenticateToken(tok2)?.actor, 'laptop');
  assert.equal(store.authenticateToken(tok1, true)?.actor, 'laptop');
  assert.equal(store.authenticateToken(tok1, false), undefined);
  store.revokeIdentity('laptop');
  assert.equal(store.authenticateToken(tok2), undefined);

  // Export and import into a brand-new SQLite database preserves issues + comments.
  const dump = store.exportSpace('work');
  const fresh = openStore(':memory:');
  t.after(() => fresh.close());
  const imported = fresh.importIssues('work', dump.issues);
  assert.equal(imported.imported, 1);
  const loaded = fresh.getIssue('work', valid.id, { includeComments: true });
  assert.equal(loaded.title, 'Valid work item');
  assert.equal(loaded.comments?.length, 1);
  assert.equal(loaded.comments?.[0].text, 'Started investigation');

  // Direct TOML parser check.
  assert.deepEqual(
    parseSimpleToml('a = true\nb = 42\nc = ["x", "y"] # comment'),
    { a: true, b: 42, c: ['x', 'y'] }
  );
});

test('revoked tokens stay dead after re-enrollment; creates use authenticated attribution; re-import keeps dependents', (t) => {
  const store = openStore(':memory:');
  t.after(() => store.close());

  const stolen = 's'.repeat(64);
  const fresh = 'f'.repeat(64);
  store.upsertIdentity({ actor: 'laptop', tokenSha256: hashToken(stolen) });
  store.revokeIdentity('laptop');
  store.upsertIdentity({ actor: 'laptop', tokenSha256: hashToken(fresh) });
  assert.equal(store.authenticateToken(stolen, true), undefined);
  assert.equal(store.authenticateToken(fresh, true)?.actor, 'laptop');

  const mine = store.createIssue(
    'work',
    { title: 'Mine', owner: 'someone-else' },
    'laptop'
  );
  assert.equal(mine.owner, 'laptop');
  assert.throws(
    () =>
      store.createIssue(
        'work',
        { title: 'Forged', assignee: 'someone-else', status: 'in_progress' },
        'laptop'
      ),
    { status: 403 }
  );

  const a = store.createIssue('work', { title: 'A' }, 'laptop');
  const b = store.createIssue('work', { title: 'B' }, 'laptop');
  store.addDependency('work', b.id, a.id, 'blocks');
  store.importIssues('work', [{ id: a.id, title: 'A again' }]);
  const ready = store.readyIssues('work').items.map((i) => i.id);
  assert.ok(!ready.includes(b.id), 'B stays blocked by A');
});

test('policy checks use the base machine; updates cannot close', () => {
  const store = openStore(':memory:');
  store.updateSpacePolicy('work', {
    dispatch_actors: ['alice'],
    dispatch_labels: ['dispatch']
  });
  const task = store.createIssue(
    'work',
    { title: 'Dispatched', labels: ['dispatch'] },
    'alice/codex/123456789abc'
  );
  assert.equal(task.owner, 'alice/codex/123456789abc');
  assert.throws(
    () =>
      store.createIssue(
        'work',
        { title: 'Not allowed', labels: ['dispatch'] },
        'mallory/codex/123456789abc'
      ),
    { status: 400 }
  );
  assert.throws(
    () =>
      store.updateIssue(
        'work',
        task.id,
        { status: 'closed' },
        'alice/codex/123456789abc'
      ),
    { status: 400 }
  );
  store.close();
});
