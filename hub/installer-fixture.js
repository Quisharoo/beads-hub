import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** @param {string} directory */
export async function stampRelease(directory) {
  const assets = join(directory, 'scripts');
  const setupSource = join(assets, 'beads-agent-setup.js');
  await cp(new URL('../scripts', import.meta.url), assets, { recursive: true });
  const hub = join(directory, 'hub');
  await cp(new URL('.', import.meta.url), hub, {
    recursive: true,
    filter: (path) => !path.endsWith('/node_modules')
  });
  await symlink(
    fileURLToPath(new URL('node_modules', import.meta.url)),
    join(hub, 'node_modules'),
    'dir'
  );
  const stamping = spawnSync(
    process.execPath,
    ['scripts/refresh-installer.js'],
    {
      cwd: directory,
      encoding: 'utf8'
    }
  );
  assert.equal(
    stamping.status,
    0,
    'One owner for derived checksums. Keep 64 zeros in the setup template. ' +
      stamping.stderr
  );
  return { assets, setupSource, hub, checksum: stamping.stdout.trim() };
}
