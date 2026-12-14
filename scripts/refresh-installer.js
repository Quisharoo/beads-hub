import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { renderInstaller } from '../hub/enroll.js';

/** @param {string} bytes */
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Only stamp a fresh release. The consumer verifies setup separately.
const setup = new URL('beads-agent-setup.js', import.meta.url);
const template = await readFile(setup, 'utf8');
const placeholder = 'digest = "' + '0'.repeat(64) + '"';
if (template.split(placeholder).length !== 2)
  throw new Error(
    'Expected one zero installer pin. Restore the template and stamp only a fresh release.'
  );
const canonical = (await renderInstaller()).replace(
  /[a-f0-9]{64} {2}beads-agent-setup\.js/,
  '0'.repeat(64) + '  beads-agent-setup.js'
);
await writeFile(
  setup,
  template.replace(placeholder, `digest = "${digest(canonical)}"`)
);
// Exact post-stamp bytes for the live endpoint check and manual installs.
console.log(digest(await renderInstaller()));
