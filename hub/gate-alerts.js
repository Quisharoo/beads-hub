// Push one generic phone alert when a human gate opens. It polls the open gates:
// the list is the current state, so a restart or an outage cannot lose a gate.
import { realpathSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { push } from './admin.js';

const gates = z.object({
  has_more: z.boolean(),
  items: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      await_type: z.string().optional()
    })
  )
});

/**
 * @param {object} options
 * @param {string} options.directory - Hub configuration directory.
 * @param {string} options.seenFile - Open gates already alerted.
 * @param {string} options.adminUrl
 * @param {string} [options.core]
 * @param {typeof fetch} [options.send]
 */
export async function gateAlerts({
  directory,
  seenFile,
  adminUrl,
  core = 'http://127.0.0.1:18131',
  send = fetch
}) {
  const token = (
    await readFile(join(directory, 'gateway-token'), 'utf8')
  ).trim();
  const result = await send(core + '/v0/beads/issues?type=gate&limit=1000', {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (!result.ok)
    throw new Error('Core refused the gate list: ' + result.status);
  const list = gates.parse(await result.json());
  if (list.has_more)
    throw new Error('Over 1000 open gates. Resolve stale ones: bdh gate list');
  const open = list.items
    .filter((g) => g.await_type === 'human' && g.status !== 'closed')
    .map((g) => g.id);
  const seen = z.array(z.string()).parse(
    JSON.parse(
      await readFile(seenFile, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return '[]';
      })
    )
  );
  const fresh = open.filter((id) => !seen.includes(id));
  // A failed push throws before the gate is recorded, so the next run retries.
  if (
    fresh.length &&
    !(await push(directory, adminUrl, 'Decision waiting', send))
  )
    return 0;
  await writeFile(seenFile + '.next', JSON.stringify(open), { mode: 0o600 });
  await rename(seenFile + '.next', seenFile);
  return fresh.length;
}

// The unit runs this through the `current` symlink, so compare real paths.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const host = process.env.BEADS_EXPECTED_HOST;
  if (!host) throw new Error('Set BEADS_EXPECTED_HOST in deploy.env.');
  const sent = await gateAlerts({
    directory: join(homedir(), '.config/beads-hub'),
    seenFile: join(homedir(), '.local/state/beads-hub/gate-alerts.json'),
    adminUrl: 'https://' + host + ':10000/admin'
  });
  if (sent) console.info('alerted new_human_gates=%d', sent);
}
