import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

/** @param {string|undefined} name */
function homeSpace(name) {
  const env = { ...process.env };
  delete env.BEADS_HOME_SPACE;
  if (name !== undefined) env.BEADS_HOME_SPACE = name;
  return execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { homeSpace } from './hub/home-space.js'; console.log(homeSpace)"
    ],
    {
      cwd: new URL('..', import.meta.url),
      env,
      stdio: ['ignore', 'pipe', 'ignore']
    }
  )
    .toString()
    .trim();
}

test('the home space is household unless BEADS_HOME_SPACE names it', () => {
  assert.equal(homeSpace(undefined), 'household');
  assert.equal(homeSpace('pantry'), 'pantry');
});

test('a bad BEADS_HOME_SPACE is refused', () => {
  assert.throws(() => homeSpace('../x'));
});
