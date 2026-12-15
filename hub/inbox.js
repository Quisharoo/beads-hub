// Decision inbox: each open human gate becomes a GitHub issue assigned to the
// owner, opened by a GitHub App so the owner is notified. Closing the issue
// reports task completion or answers a decision.
import { execFile } from 'node:child_process';
import { createSign } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { parseGate, renderGate } from './human-gate.js';

const api = 'https://api.github.com';
const accepted =
  'Accepted the recommendation (inbox issue closed without a comment).';

/**
 * Read the inbox configuration, or null when the inbox is not set up.
 *
 * @param {string} directory
 */
export async function inboxConfig(directory) {
  const files = await Promise.all(
    ['inbox-app.env', 'inbox-app.pem'].map((name) =>
      readFile(join(directory, name), 'utf8')
    )
  ).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!files) return null;
  const [env, key] = files;
  const values = Object.fromEntries(
    env
      .split('\n')
      .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2].trim()])
  );
  const parsed = z
    .object({
      INBOX_APP_ID: z.string().regex(/^\d+$/),
      INBOX_REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/)
    })
    .parse(values);
  const [owner, repo] = parsed.INBOX_REPO.split('/');
  return {
    appId: parsed.INBOX_APP_ID,
    owner,
    repo,
    assignee: values.INBOX_ASSIGNEE || owner,
    key
  };
}

/** @param {string|Buffer} value */
const b64 = (value) => Buffer.from(value).toString('base64url');

/**
 * @param {NonNullable<Awaited<ReturnType<typeof inboxConfig>>>} config
 * @param {typeof fetch} send
 */
async function token(config, send) {
  const now = Math.floor(Date.now() / 1000);
  const body =
    b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' })) +
    '.' +
    b64(JSON.stringify({ iat: now - 60, exp: now + 540, iss: config.appId }));
  const jwt =
    body + '.' + b64(createSign('RSA-SHA256').update(body).sign(config.key));
  const app = { Authorization: 'Bearer ' + jwt };
  const installation = z
    .object({ id: z.number() })
    .parse(
      await github(
        send,
        'GET',
        `/repos/${config.owner}/${config.repo}/installation`,
        app
      )
    );
  // Scoped to the inbox and issues, whatever the installation allows.
  const minted = z.object({ token: z.string() }).parse(
    await github(
      send,
      'POST',
      `/app/installations/${installation.id}/access_tokens`,
      app,
      {
        repositories: [config.repo],
        permissions: { issues: 'write' }
      }
    )
  );
  return { Authorization: 'Bearer ' + minted.token };
}

/**
 * @param {typeof fetch} send
 * @param {string} method
 * @param {string} path
 * @param {Record<string,string>} auth
 * @param {unknown} [body]
 */
async function github(send, method, path, auth, body) {
  const result = await send(api + path, {
    method,
    headers: {
      ...auth,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'beads-hub-inbox'
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (!result.ok)
    throw new Error(`GitHub refused ${method} ${path}: ${result.status}`);
  return result.json();
}

/**
 * Resolve a gate through the hub client, as this host's identity.
 *
 * @param {string} id
 * @param {string} reason
 * @param {(...args:string[])=>Promise<{stdout:string}>} [run]
 */
export async function resolveWithBdh(
  id,
  reason,
  run = (...args) => promisify(execFile)('bdh', args, { timeout: 30000 })
) {
  // The waiting work may have lost its session: hand it to ops-dispatch with the answer.
  const { stdout } = await run('show', id, '--json', '--include-dependents');
  const shown = JSON.parse(stdout);
  const blocked = z
    .array(z.object({ id: z.string(), dependency_type: z.string() }))
    .parse((Array.isArray(shown) ? shown[0] : shown).dependents ?? [])
    .filter((d) => d.dependency_type === 'blocks');
  // Queue while still blocked so a failed update is retried next sync.
  for (const bead of blocked)
    await run(
      'update',
      bead.id,
      '--add-label',
      'dispatch',
      '--append-notes',
      `Inbox ${id}: ${reason}`
    );
  // Beads caps closure reasons at 255 characters. The full answer is already queued above.
  const summary =
    Array.from(reason).length <= 255
      ? reason
      : 'Owner replied in the decision inbox. See the linked task notes for the full answer.';
  await run('gate', 'resolve', id, '--reason', summary);
}

/**
 * The ask: the gate's reason, without the core's "Ad-hoc gate blocking" header.
 *
 * @param {string} [description]
 */
export function askOf(description) {
  const text = (description ?? '').trim();
  const reason = text.match(/^Reason:\s*([\s\S]*)$/m);
  return (reason ? reason[1] : text).trim() || 'A decision is waiting.';
}

/**
 * Sync open human gates with inbox issues. Returns [opened, answered].
 *
 * @param {object} options
 * @param {NonNullable<Awaited<ReturnType<typeof inboxConfig>>>} options.config
 * @param {{id:string,description?:string}[]} options.open - Open human gates.
 * @param {string} options.stateFile - Gate id to issue number.
 * @param {typeof fetch} [options.send]
 * @param {(id:string, reason:string)=>Promise<void>} [options.resolve]
 */
export async function syncInbox({
  config,
  open,
  stateFile,
  send = fetch,
  resolve = resolveWithBdh
}) {
  /** @type {Record<string, number>} */
  const issues = z.record(z.string(), z.number()).parse(
    JSON.parse(
      await readFile(stateFile, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return '{}';
      })
    )
  );
  const save = async () => {
    await writeFile(stateFile + '.next', JSON.stringify(issues), {
      mode: 0o600
    });
    await rename(stateFile + '.next', stateFile);
  };
  const fresh = open.filter((gate) => !(gate.id in issues));
  if (!fresh.length && !Object.keys(issues).length) return [0, 0];
  const auth = await token(config, send);
  const path = `/repos/${config.owner}/${config.repo}/issues`;
  let opened = 0;
  let answered = 0;
  const asks = new Map(
    open.map((gate) => [gate.id, parseGate(gate.description).data])
  );
  for (const gate of fresh) {
    const typed = asks.get(gate.id);
    // Keep pre-upgrade gates readable until their owners answer them.
    const legacy = typed ? '' : askOf(gate.description);
    const { title, body } = typed
      ? renderGate(gate.id, typed)
      : {
          title: legacy.split('\n')[0].slice(0, 120),
          body:
            legacy +
            `\n\n---\nClose this issue with no comment to accept the recommendation. ` +
            `To answer differently, comment first, then close. Beads gate: \`${gate.id}\`.`
        };
    const issue = z.object({ number: z.number() }).parse(
      await github(send, 'POST', path, auth, {
        title,
        body,
        assignees: [config.assignee]
      })
    );
    issues[gate.id] = issue.number;
    opened++;
    await save();
  }
  const openIds = new Set(open.map((gate) => gate.id));
  for (const [id, number] of Object.entries(issues)) {
    const issue = z
      .object({ state: z.string() })
      .parse(await github(send, 'GET', `${path}/${number}`, auth));
    if (!openIds.has(id)) {
      // Answered elsewhere: close the issue so the inbox only holds real asks.
      if (issue.state === 'open')
        await github(send, 'PATCH', `${path}/${number}`, auth, {
          state: 'closed',
          state_reason: 'completed'
        });
    } else if (issue.state === 'closed') {
      const comments = z
        .array(
          z.object({ body: z.string(), user: z.object({ type: z.string() }) })
        )
        .parse(
          await github(
            send,
            'GET',
            `${path}/${number}/comments?per_page=100`,
            auth
          )
        );
      const answer = comments
        .filter((c) => c.user.type !== 'Bot')
        .at(-1)
        ?.body.trim();
      const ask = asks.get(id);
      const fallback = ask ? renderGate(id, ask).answer : accepted;
      const comment = answer ? 'Owner answered: ' + answer : '';
      await resolve(
        id,
        ask?.kind === 'task'
          ? [fallback, comment].filter(Boolean).join(' ')
          : comment || fallback
      );
      answered++;
    } else continue;
    delete issues[id];
    await save();
  }
  return [opened, answered];
}
