// Wake an agent by webhook when a handoff addressed to it is waiting.
// Polling the hub costs nothing; the agent only spends a turn when there is work.
import { realpathSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Re-send a handoff nobody has claimed, so one lost webhook cannot lose it.
export const RESEND_MS = 60 * 60 * 1000;

const config = z.object({
  targets: z
    .array(
      z.object({
        label: z.string().regex(/^handoff-[a-z0-9-]+$/),
        url: z.string().url().startsWith('https://')
      })
    )
    .min(1)
});

const issues = z.object({
  has_more: z.boolean(),
  items: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      assignee: z.string().nullish()
    })
  )
});

/** @param {string} file */
async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT')
      return undefined;
    throw error;
  }
}

/**
 * @param {object} options
 * @param {string} options.directory - Hub configuration directory.
 * @param {string} options.stateFile - Bead id to when it was last sent.
 * @param {string} [options.core]
 * @param {typeof fetch} [options.send]
 * @param {() => number} [options.now]
 * @returns {Promise<number>} Handoffs sent.
 */
export async function handoffWake({
  directory,
  stateFile,
  core = 'http://127.0.0.1:18131',
  send = fetch,
  now = Date.now
}) {
  const raw = await readJson(join(directory, 'handoff-wake.json'));
  if (!raw) {
    console.error('Handoff wake requires handoff-wake.json in %s', directory);
    return 0;
  }
  const { targets } = config.parse(raw);
  const token = (
    await readFile(join(directory, 'gateway-token'), 'utf8')
  ).trim();
  /** @type {Record<string, number>} */
  const previous = (await readJson(stateFile)) ?? {};
  /** @type {Record<string, number>} */
  const next = {};
  let sent = 0;
  for (const { label, url } of targets) {
    const result = await send(
      core +
        '/v0/beads/issues?status=open&limit=1000&label=' +
        encodeURIComponent(label),
      {
        headers: { Authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      }
    );
    if (!result.ok)
      throw new Error('Core refused the handoff list: ' + result.status);
    const list = issues.parse(await result.json());
    if (list.has_more) throw new Error('Over 1000 open ' + label + ' beads');
    const waiting = list.items
      .filter((i) => i.status === 'open' && !i.assignee)
      .map((i) => i.id);
    const due = waiting.filter(
      (id) => !(id in previous) || now() - previous[id] >= RESEND_MS
    );
    for (const id of waiting) if (!due.includes(id)) next[id] = previous[id];
    if (!due.length) continue;
    // Ids only: the agent reads the beads itself, with its own credentials.
    const hook = await send(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label, ids: due }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    if (!hook.ok) {
      // Leave them unsent so the next run tries again.
      console.error('%s webhook answered %d', label, hook.status);
      for (const id of due) if (id in previous) next[id] = previous[id];
      continue;
    }
    for (const id of due) next[id] = now();
    sent += due.length;
    console.info('woke %s ids=%s', label, due.join(','));
  }
  await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });
  await writeFile(stateFile + '.tmp', JSON.stringify(next) + '\n', {
    mode: 0o600
  });
  await rename(stateFile + '.tmp', stateFile);
  return sent;
}

// The unit runs this through the `current` symlink, so compare real paths.
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await handoffWake({
    directory: join(homedir(), '.config/beads-hub'),
    stateFile: join(homedir(), '.local/state/beads-hub/handoff-wake.json')
  });
}
