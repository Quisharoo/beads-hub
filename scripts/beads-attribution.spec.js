import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = new URL('./beads-attribution.py', import.meta.url).pathname;

/** @param {...string} args */
function run(...args) {
  const dir = mkdtempSync(join(tmpdir(), 'bdh-'));
  const fake = join(dir, 'bd');
  writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
  const out = execFileSync('python3', [script, fake, ...args], {
    env: { ...process.env, BEADS_ACTOR: 'test' },
    encoding: 'utf8'
  });
  return out.trim().split('\n');
}

test('ready leaves epics out by default', () => {
  assert.deepEqual(run('ready', '--json'), [
    'ready',
    '--json',
    '--exclude-type=epic'
  ]);
});

test('ready keeps an explicit type filter', () => {
  assert.deepEqual(run('ready', '-t', 'epic'), ['ready', '-t', 'epic']);
  assert.deepEqual(run('ready', '--type=bug'), ['ready', '--type=bug']);
  assert.deepEqual(run('ready', '--exclude-type', 'chore'), [
    'ready',
    '--exclude-type',
    'chore'
  ]);
});

test('other commands are unchanged', () => {
  assert.deepEqual(run('update', 'hub-1', '--status', 'open'), [
    'update',
    'hub-1',
    '--status',
    'open'
  ]);
});
