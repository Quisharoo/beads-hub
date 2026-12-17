import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { missingTrees } from './check-setup.js';

const script = fileURLToPath(new URL('check-setup.js', import.meta.url));

test('npm run all names npm run setup when dependencies are missing', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'check-setup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  assert.deepEqual(missingTrees(root), ['.', 'hub']);
  assert.throws(
    () => execFileSync('node', [script], { cwd: root, stdio: 'pipe' }),
    (error) =>
      /Run npm run setup first/.test(String(/** @type {any} */ (error).stderr))
  );

  for (const tree of ['.', 'hub']) {
    mkdirSync(join(root, tree, 'node_modules'), { recursive: true });
    writeFileSync(join(root, tree, 'node_modules', '.package-lock.json'), '{}');
  }
  assert.deepEqual(missingTrees(root), []);
  execFileSync('node', [script], { cwd: root, stdio: 'pipe' });
});
