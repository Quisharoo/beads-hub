// Tell the owner when a human gate opens. It polls the open gates: the list is
// the current state, so a restart or an outage cannot lose a gate. With the
// decision inbox set up, the inbox issue is the alert and the answer; otherwise
// one generic ntfy push.
import { realpathSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { push } from './admin.js';
import { openHumanGates } from './gates.js';
import { inboxConfig, syncInbox } from './inbox.js';

/**
 * @param {object} options
 * @param {string} options.directory - Hub configuration directory.
 * @param {string} options.seenFile - Open gates already alerted.
 * @param {string} options.adminUrl
 * @param {string} [options.core]
 * @param {typeof fetch} [options.send]
 * @param {string} [options.inboxFile] - Gate id to inbox issue number.
 * @param {(id:string, reason:string)=>Promise<void>} [options.resolve]
 */
export async function gateAlerts({
  directory,
  seenFile,
  adminUrl,
  core = 'http://127.0.0.1:18131',
  send = fetch,
  inboxFile = seenFile.replace(/\.json$/, '') + '-inbox.json',
  resolve
}) {
  const gates = await openHumanGates(directory, core, send);
  const config = await inboxConfig(directory);
  if (config) {
    const [opened, answered] = await syncInbox({
      config,
      open: gates,
      stateFile: inboxFile,
      send,
      resolve
    });
    if (answered) console.info('answered human_gates=%d', answered);
    return opened;
  }
  const open = gates.map((g) => g.id);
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
