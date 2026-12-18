import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inboxApprovers } from './inbox-approvers.js';

test('only named inbox approvers can answer, regardless of case', () => {
  const team = inboxApprovers('owner', 'first, SECOND, first');
  assert.deepEqual(team.assignees, ['first', 'SECOND']);
  assert.ok(team.allows('FIRST'));
  assert.ok(team.allows('second'));
  assert.equal(team.allows('owner'), false);
  assert.equal(team.allows(), false);
  assert.ok(inboxApprovers('legacy').allows('Legacy'));
});

test('invalid approver lists fail without falling back to the owner', () => {
  for (const list of ['', 'first,', 'org/team', '@role', 'one two'])
    assert.throws(() => inboxApprovers('owner', list), /individual/);
  const many = Array.from({ length: 11 }, (_, i) => 'user' + i);
  assert.throws(() => inboxApprovers('owner', many.join(',')), /at most 10/);
});
