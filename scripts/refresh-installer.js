import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { renderInstaller } from '../hub/enroll.js';

/** @param {string} bytes */
function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * @param {string} path
 * @param {RegExp} pattern
 * @param {string} hash
 */
async function pin(path, pattern, hash) {
  const file = new URL(path, import.meta.url);
  const text = await readFile(file, 'utf8');
  if (text.match(pattern)?.length !== 1)
    throw new Error('Expected one pin in ' + path);
  await writeFile(file, text.replace(pattern, hash));
}

// Match the bootstrap's canonicalization before hashing the final bytes.
const canonical = (await renderInstaller()).replace(
  /[a-f0-9]{64} {2}beads-agent-setup\.js/,
  '0'.repeat(64) + '  beads-agent-setup.js'
);
await pin(
  'beads-agent-setup.js',
  /(?<=^digest = ")[a-f0-9]{64}/gm,
  digest(canonical)
);
await pin(
  '../docs/client.md',
  /\b[a-f0-9]{64}\b/g,
  digest(await renderInstaller())
);

await writeFile(
  new URL('../.claude/hooks/beads-cloud.py', import.meta.url),
  execFileSync(process.execPath, [
    fileURLToPath(new URL('beads-agent-setup.js', import.meta.url)),
    'print-cloud-hook'
  ])
);
