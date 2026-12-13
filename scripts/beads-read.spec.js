import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = new URL('./beads-read.py', import.meta.url).pathname;

/**
 * @param {string[]} args - CLI arguments.
 * @param {string} [mode] - Simulated backend behavior.
 */
function run(args, mode = 'unsupported') {
  const dir = mkdtempSync(join(tmpdir(), 'beads-read-'));
  const fake = join(dir, 'bd');
  const calls = join(dir, 'calls');
  writeFileSync(
    fake,
    `#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ['TEST_CALLS'], 'a') as f: f.write(json.dumps(args)+'\\n')
mode = os.environ['TEST_MODE']
if mode == 'native':
    print('native output'); sys.exit(0)
if mode == 'denied' or (mode == 'fallback-denied' and '--limit=0' in args):
    print('unauthorized', file=sys.stderr); sys.exit(7)
if args[0] == 'search' or any(a.startswith('--title') for a in args):
    capability = 'search' if args[0] == 'search' else 'title'
    print(f'Error: operation "Reader.List" not supported by the http backend (capability "issues.list.{capability}" not advertised by bd serve)', file=sys.stderr); sys.exit(1)
rows = [
 {'id':'test-1','title':'Unrelated','status':'open','priority':1,'issue_type':'task'},
 {'id':'test-2','title':'Fixed SEARCH defect','status':'closed','priority':2,'issue_type':'bug'},
 {'id':'test-3','title':'Search incident','status':'open','priority':2,'issue_type':'bug'}]
if '--status' in args: rows = [r for r in rows if r['status'] == args[args.index('--status')+1]]
print(json.dumps(rows))
`,
    { mode: 0o700 }
  );
  try {
    const result = spawnSync('python3', [script, fake, ...args], {
      env: { ...process.env, TEST_MODE: mode, TEST_CALLS: calls },
      encoding: 'utf8'
    });
    return {
      ...result,
      calls: readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('search includes closed matches and applies its limit after matching', () => {
  const r = run(['search', 'search', '--json', '--limit', '1']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(
    JSON.parse(r.stdout).map((/** @type {{id: string}} */ row) => row.id),
    ['test-2']
  );
  assert.deepEqual(r.calls[1], ['list', '--all', '--limit=0', '--json']);
});

test('title filters retain explicit status and ID queries match prefixes', () => {
  const title = run(['list', '--title=SEARCH', '--status', 'open', '--json']);
  assert.deepEqual(
    JSON.parse(title.stdout).map((/** @type {{id: string}} */ row) => row.id),
    ['test-3']
  );
  const id = run(['search', '--query', 'test-2', '--json']);
  assert.deepEqual(
    JSON.parse(id.stdout).map((/** @type {{id: string}} */ row) => row.id),
    ['test-2']
  );
});

test('native success and unrelated failures are never replaced with local results', () => {
  const native = run(['search', 'search'], 'native');
  assert.equal(native.stdout, 'native output\n');
  assert.equal(native.calls.length, 1);
  for (const mode of ['denied', 'fallback-denied']) {
    const r = run(['search', 'search', '--json'], mode);
    assert.equal(r.status, 7);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'unauthorized\n');
  }
});

test('unlimited and readable search output work without mutating tasks', () => {
  const r = run(['search', 'SEARCH', '--limit=0']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(
    r.stdout,
    /test-2 \[P2\] \[bug\] \[closed\] Fixed SEARCH defect/
  );
  assert.match(r.stdout, /test-3/);
  assert.ok(r.calls.every((args) => ['search', 'list'].includes(args[0])));
});

test('compact limits and query flags filter before limiting', () => {
  const r = run(['search', '--query=SEARCH', '-n1', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(
    JSON.parse(r.stdout).map((/** @type {{id: string}} */ row) => row.id),
    ['test-2']
  );
});

test('formatting modes the adapter cannot preserve retain the native failure', () => {
  const r = run(['search', 'search', '--long']);
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 1);
  assert.match(r.stderr, /not advertised/);
});
