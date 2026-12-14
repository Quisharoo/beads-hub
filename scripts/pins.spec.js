import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (/** @type {string} */ path) =>
  readFileSync(new URL('../' + path, import.meta.url), 'utf8');

// The hub core, the stock maintenance binary, the client and the self-check
// must name one Beads version. hub/prepare-core.sh owns it.
test('every Beads version pin matches hub/prepare-core.sh', () => {
  const owner = read('hub/prepare-core.sh').match(
    /main\.Version=(\d+\.\d+\.\d+)/
  )?.[1];
  assert.ok(owner, 'hub/prepare-core.sh no longer sets main.Version');
  const escaped = owner.replaceAll('.', '\\.');
  const pins = {
    'hub/deploy.sh (stock bd check)': read('hub/deploy.sh').includes(
      'version\\ ' + escaped
    ),
    'scripts/install-binary.sh (client accept)': read(
      'scripts/install-binary.sh'
    ).includes('version\\ ' + escaped),
    'scripts/install-binary.sh (client download)': read(
      'scripts/install-binary.sh'
    ).includes('releases/download/v' + owner + '/'),
    'scripts/install-wrapper.sh (self-check)': read(
      'scripts/install-wrapper.sh'
    ).includes(`$core != ${owner} || $version != ${owner}`)
  };
  const stale = Object.entries(pins)
    .filter(([, ok]) => !ok)
    .map(([where]) => where);
  assert.deepEqual(
    stale,
    [],
    `Set Beads ${owner} in: ${stale.join(', ')}, then run node scripts/refresh-installer.js`
  );
});
