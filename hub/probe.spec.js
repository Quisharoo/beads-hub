import { test } from 'node:test';
import assert from 'node:assert/strict';

// Deliberately failing: proves ops-sync files a bead for a stuck PR (hub-jsx3.4). Do not merge.
test('probe fails on purpose', () => assert.equal(1, 2));
