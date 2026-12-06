import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const fixture = mkdtempSync(join(tmpdir(), 'beads-ui-patch-'));
const bd_bin = join(fixture, 'bd');
const previous_bd_bin = process.env.BD_BIN;
const adapter_url = pathToFileURL(
  join(fixture, 'node_modules/beads-ui/server/list-adapters.js')
);

/**
 * @typedef {{ ok: true, items: {id: string}[], unavailable?: boolean } |
 *   { ok: false, error: {message: string} }} ListResult
 */
/** @type {(spec: {type: string}) => Promise<ListResult>} */
let fetchListForSubscription;

before(async () => {
  cpSync(
    fileURLToPath(new URL('node_modules/', import.meta.url)),
    join(fixture, 'node_modules'),
    { recursive: true, verbatimSymlinks: true }
  );
  execFileSync('bash', [
    fileURLToPath(new URL('../patch-board.sh', import.meta.url)),
    fixture
  ]);
  writeFileSync(
    bd_bin,
    `#!/usr/bin/env node
const args = process.argv.slice(2).filter(arg => arg !== '--sandbox');
function fail(error) {
  console.log(JSON.stringify({ error, schema_version: 1 }));
  process.exit(1);
}
if (args[0] === 'blocked') {
  if (process.env.TEST_BOARD_FAILURE === 'unrelated') fail('request rejected: unauthorized');
  fail('bd serve at http://127.0.0.1:18131 (bd_version 1.3.4) does not advertise capability "blocked.list", which listBlockedIssues requires');
}
if (args[0] === 'epic' && args[1] === 'status') {
  if (process.env.TEST_BOARD_FAILURE === 'unrelated') fail('getting epic status: operation "Other" not supported by the http backend');
  fail('getting epic status: operation "GetEpicsEligibleForClosure" not supported by the http backend');
}
if (args[0] === 'list' && args[args.indexOf('--type') + 1] === 'epic') {
  if (process.env.TEST_BOARD_FAILURE === 'fallback') fail('list rejected: unauthorized');
  console.log(JSON.stringify([{ id: 'test-epic', title: 'Epic from list', issue_type: 'epic' }]));
} else if (args[0] === 'list' && args[args.indexOf('--status') + 1] === 'blocked') {
  console.log(JSON.stringify([{ id: 'test-blocked', status: 'blocked' }]));
} else {
  fail('unexpected command');
}
`,
    { mode: 0o700 }
  );
  process.env.BD_BIN = bd_bin;
  ({ fetchListForSubscription } = await import(adapter_url.href));
});

after(() => {
  if (previous_bd_bin === undefined) {
    delete process.env.BD_BIN;
  } else {
    process.env.BD_BIN = previous_bd_bin;
  }
  delete process.env.TEST_BOARD_FAILURE;
  rmSync(fixture, { recursive: true, force: true });
});

test('retains explicitly blocked issues when dependency blockage is unavailable', async () => {
  const dependency = await fetchListForSubscription({ type: 'blocked-issues' });
  const explicit = await fetchListForSubscription({
    type: 'status-blocked-issues'
  });

  assert.deepEqual(dependency, { ok: true, items: [], unavailable: true });
  assert.equal(explicit.ok, true);
  if (explicit.ok) {
    assert.deepEqual(
      explicit.items.map(({ id }) => id),
      ['test-blocked']
    );
  }
});

test('lists epics when the backend cannot compute eligibility', async () => {
  const result = await fetchListForSubscription({ type: 'epics' });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.unavailable, true);
    assert.deepEqual(
      result.items.map(({ id }) => id),
      ['test-epic']
    );
  }
});

test('surfaces unrelated errors from both primary commands', async () => {
  process.env.TEST_BOARD_FAILURE = 'unrelated';

  const blocked = await fetchListForSubscription({ type: 'blocked-issues' });
  const epics = await fetchListForSubscription({ type: 'epics' });

  assert.equal(blocked.ok, false);
  assert.equal(epics.ok, false);
  if (!blocked.ok && !epics.ok) {
    assert.equal(blocked.error.message, 'request rejected: unauthorized');
    assert.match(epics.error.message, /operation "Other" not supported/);
  }
  delete process.env.TEST_BOARD_FAILURE;
});

test('surfaces a failure in the epic fallback command', async () => {
  process.env.TEST_BOARD_FAILURE = 'fallback';

  const result = await fetchListForSubscription({ type: 'epics' });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.message, 'list rejected: unauthorized');
  }
  delete process.env.TEST_BOARD_FAILURE;
});
