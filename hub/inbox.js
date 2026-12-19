// Each decision channel reports who acted. The inbox checks those identities
// against the configured approvers and decides what the answer means.
import { execFile } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { parseGate, renderGate } from './human-gate.js';

/** @typedef {NonNullable<ReturnType<typeof parseGate>['data']>} Ask */

/**
 * What a channel reports about one posted gate. The channel says who acted;
 * the core decides whether they can answer.
 *
 * @typedef {object} Reading
 * @property {boolean} closed - The owner (or someone) marked it answered.
 * @property {string} link - Where the owner can reread the decision.
 * @property {string} [by] - Channel identity that closed or answered it. The
 * resolution names it, so it must be a public id, never a token.
 * @property {boolean} [declined] - Answered no, or the task was not done.
 * @property {string} [choice] - Label of the option picked, if the channel has buttons.
 * @property {string} [at] - When it was answered (ISO 8601).
 * @property {{sender:string,text:string}[]} [replies] - Free-text replies, oldest first.
 */

/**
 * A way to reach the owner. Implement this to add a channel; the
 * contract tests in inbox.spec.js hold every channel to the same rules.
 *
 * @typedef {object} DecisionChannel
 * @property {string} name - Stable id, stored with each posted gate.
 * @property {{allows:(login?:string)=>boolean}} approvers - Who can answer.
 * @property {(id:string, ask:Ask|undefined, legacy:string)=>Promise<string>} open - Post a gate; return a channel ref.
 * @property {(ref:string)=>Promise<Reading>} read
 * @property {(ref:string)=>Promise<void>} reopen - Undo an unauthorized close.
 * @property {(ref:string)=>Promise<void>} retire - The gate was answered elsewhere.
 * @property {(text:string)=>Promise<void>} [notify] - Send plain text with nothing
 * to answer, such as a handoff wake. It never opens or resolves a gate.
 */

const accepted =
  'Accepted the recommendation (inbox issue closed without a comment).';
// "Close as not planned" is a no. Never read it as approval or as a finished task.
const declined =
  'Declined the recommendation (inbox issue closed as not planned without a comment). Do not act on it.';
const notDone =
  'Owner closed the task as not planned: it was not done. Do not treat it as complete.';

/**
 * A picked option that settles the waiting work, and where the owner decided.
 *
 * @typedef {{close:'superseded'|'wont_do', link:string}} Outcome
 */
const closeWords = { superseded: 'Superseded', wont_do: "Won't do" };

/**
 * Resolve a gate through the hub client, as this host's identity.
 *
 * @param {string} id
 * @param {string} reason
 * @param {(...args:string[])=>Promise<{stdout:string}>} [run]
 * @param {string} [receipt] - Link and time of the observed inbox closure.
 * @param {Outcome} [outcome] - The answer settles the waiting work.
 */
export async function resolveWithBdh(
  id,
  reason,
  run = (...args) => promisify(execFile)('bdh', args, { timeout: 30000 }),
  receipt,
  outcome
) {
  // The waiting work may have lost its session: hand it to ops-dispatch with the answer.
  const { stdout } = await run('show', id, '--json', '--include-dependents');
  const shown = JSON.parse(stdout);
  const blocked = z
    .array(z.object({ id: z.string(), dependency_type: z.string() }))
    .parse((Array.isArray(shown) ? shown[0] : shown).dependents ?? [])
    .filter((d) => d.dependency_type === 'blocks');
  // Dependency edges omit task metadata. Require the complete routing decision
  // before making any writes, including when a gate blocks several tasks.
  const external = new Set();
  if (blocked.length) {
    const ids = blocked.map((b) => b.id);
    const tasks = await run(
      'list',
      '--id',
      ids.join(','),
      '--all',
      '--brief',
      '--json'
    );
    const rows = z
      .array(
        z.object({
          id: z.string(),
          metadata: z
            .object({ inbox_follow_up: z.literal('external').optional() })
            .nullish()
        })
      )
      .parse(JSON.parse(tasks.stdout));
    if (ids.some((id) => !rows.some((row) => row.id === id)))
      throw new Error('Missing inbox follow-up task. Retry before resolving.');
    for (const row of rows)
      if (row.metadata?.inbox_follow_up === 'external') external.add(row.id);
  }
  // An external owner re-reads the issue at action time. A later comment
  // can change the decision, so never cache an approval for it.
  const reference = receipt ?? 'See the linked decision inbox issue.';
  for (const bead of blocked) {
    const managed = external.has(bead.id);
    if (outcome && !managed) {
      // The gate still blocks it until resolved below, so force the close.
      // A failure here leaves the gate open for the next run to retry.
      await run(
        'close',
        bead.id,
        '--force',
        '--reason',
        `${closeWords[outcome.close]} by owner decision ${outcome.link} (gate ${id})`
      );
      continue;
    }
    await run(
      'update',
      bead.id,
      ...(managed ? [] : ['--add-label', 'dispatch']),
      '--append-notes',
      `Inbox ${id}: ${managed ? reference : reason}`
    );
  }
  const answer = external.size ? reference : reason;
  const summary =
    Array.from(answer).length <= 255
      ? answer
      : 'Owner replied in the decision inbox. See the linked task notes for the full answer.';
  await run('gate', 'resolve', id, '--reason', summary);
}

/**
 * Resolve a gate directly against the local core HTTP API without spawning a
 * loopback `bdh` subprocess or requiring the hub host to enroll itself.
 *
 * @param {Object} options
 * @param {string} [options.directory] - Hub configuration directory holding gateway-token.
 * @param {string} [options.token] - Direct bearer token (used when directory is omitted).
 * @param {string} [options.core] - Core base URL.
 * @param {typeof fetch} [options.send]
 * @param {string} [options.actor]
 * @param {string} id
 * @param {string} reason
 * @param {string} [receipt] - Link and time of the observed inbox closure.
 * @param {Outcome} [outcome] - The answer settles the waiting work.
 */
export async function resolveWithCore(
  {
    directory,
    token,
    core = 'http://127.0.0.1:18131',
    send = fetch,
    actor = 'inbox'
  },
  id,
  reason,
  receipt,
  outcome
) {
  const bearer =
    token ??
    (directory
      ? (await readFile(join(directory, 'gateway-token'), 'utf8')).trim()
      : '');
  if (!bearer) throw new Error('Missing core gateway token for inbox resolve.');

  /**
   * @param {string} method
   * @param {string} path
   * @param {Object} [body]
   */
  async function request(method, path, body) {
    const reply = await send(core + '/v0/beads' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + bearer,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    });
    if (!reply.ok) {
      throw new Error(
        `Core returned HTTP ${reply.status} for ${method} ${path}`
      );
    }
    return reply.json();
  }

  const shown = await request(
    'GET',
    `/issues/${encodeURIComponent(id)}?include_dependents=true`
  );
  const blocked = z
    .array(z.object({ id: z.string(), dependency_type: z.string() }))
    .parse((Array.isArray(shown) ? shown[0] : shown)?.dependents ?? [])
    .filter((d) => d.dependency_type === 'blocks');

  // Read every blocked task before mutating anything so partial updates never happen.
  /** @type {Map<string, {notes: string, external: boolean}>} */
  const details = new Map();
  for (const bead of blocked) {
    const raw = await request('GET', `/issues/${encodeURIComponent(bead.id)}`);
    const row = z
      .object({
        id: z.string(),
        notes: z.string().nullish(),
        metadata: z
          .object({ inbox_follow_up: z.literal('external').optional() })
          .nullish()
      })
      .parse(Array.isArray(raw) ? raw[0] : raw);
    details.set(row.id, {
      notes: row.notes ?? '',
      external: row.metadata?.inbox_follow_up === 'external'
    });
  }

  const reference = receipt ?? 'See the linked decision inbox issue.';
  let hasExternal = false;
  for (const bead of blocked) {
    const info = details.get(bead.id);
    if (!info) {
      throw new Error('Missing inbox follow-up task. Retry before resolving.');
    }
    if (info.external) hasExternal = true;
    if (outcome && !info.external) {
      await request('POST', `/issues/${encodeURIComponent(bead.id)}:close`, {
        actor,
        force: true,
        reason: `${closeWords[outcome.close]} by owner decision ${outcome.link} (gate ${id})`
      });
      continue;
    }
    const line = `Inbox ${id}: ${info.external ? reference : reason}`;
    const notes = info.notes ? `${info.notes}\n${line}` : line;
    await request('PATCH', `/issues/${encodeURIComponent(bead.id)}`, {
      actor,
      patch: {
        ...(info.external ? {} : { add_labels: ['dispatch'] }),
        notes
      }
    });
  }

  const answer = hasExternal ? reference : reason;
  const summary =
    Array.from(answer).length <= 255
      ? answer
      : 'Owner replied in the decision inbox. See the linked task notes for the full answer.';
  await request('POST', `/issues/${encodeURIComponent(id)}:close`, {
    actor,
    reason: summary
  });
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

const state = z.record(
  z.string(),
  z.union([
    z.number().transform((n) => ({ channel: 'github', ref: String(n) })),
    z.object({ channel: z.string(), ref: z.string() })
  ])
);

/**
 * @param {Ask|undefined} ask
 * @param {Reading} reading
 * @param {string} id
 * @param {DecisionChannel['approvers']} approvers
 * @returns {{answer:string, outcome?:Outcome}}
 */
function answerOf(ask, reading, id, approvers) {
  const latest = (reading.replies ?? [])
    .filter((r) => approvers.allows(r.sender))
    .at(-1);
  const reply = latest?.text;
  const picked =
    ask?.kind === 'decision' && reading.choice
      ? ask.options.find((o) => o.label === reading.choice)
      : undefined;
  const fallback = reading.declined
    ? ask?.kind === 'task'
      ? notDone
      : declined
    : picked && !picked.recommended
      ? `Owner chose: ${picked.label}. ${picked.outcome}`
      : ask
        ? renderGate(id, ask).answer
        : accepted;
  const comment = reply
    ? (reading.declined
        ? 'Owner answered (closed as not planned): '
        : 'Owner answered: ') + reply
    : '';
  const answer =
    ask?.kind === 'task'
      ? [fallback, comment].filter(Boolean).join(' ')
      : comment || fallback;
  // With several approvers the record must say which one answered. The id is
  // the channel's own identity for them (a login, user id or Matrix id).
  const who = latest?.sender ?? reading.by;
  // Only a clean pick settles the work. A comment or a decline means the owner
  // said something the option did not, so an agent reads it.
  const chosen =
    ask?.kind === 'decision' && !reply && !reading.declined
      ? (picked ?? ask.options.find((o) => o.recommended))
      : undefined;
  return {
    answer: who ? `${answer} (answered by ${who})` : answer,
    ...(chosen?.close
      ? { outcome: { close: chosen.close, link: reading.link } }
      : {})
  };
}

/**
 * Sync open human gates with the owner's decision channels.
 * Returns [opened, answered].
 *
 * @param {object} options
 * @param {DecisionChannel[]} options.channels - The first posts new gates.
 * @param {{id:string,description?:string}[]} options.open - Open human gates.
 * @param {string} options.stateFile - Gate id to {channel, ref}.
 * @param {(id:string, reason:string, receipt:string, outcome?:Outcome)=>Promise<void>} [options.resolve]
 */
export async function syncInbox({
  channels,
  open,
  stateFile,
  resolve = (id, reason, receipt, outcome) =>
    resolveWithBdh(id, reason, undefined, receipt, outcome)
}) {
  const posted = state.parse(
    JSON.parse(
      await readFile(stateFile, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return '{}';
      })
    )
  );
  const save = async () => {
    await writeFile(stateFile + '.next', JSON.stringify(posted), {
      mode: 0o600
    });
    await rename(stateFile + '.next', stateFile);
  };
  const byName = new Map(channels.map((c) => [c.name, c]));
  const asks = new Map(
    open.map((gate) => [gate.id, parseGate(gate.description).data])
  );
  let opened = 0;
  let answered = 0;
  const [route] = channels;
  if (!route) throw new Error('No decision channel is configured');
  for (const gate of open.filter((g) => !(g.id in posted))) {
    const ask = asks.get(gate.id);
    // Keep pre-upgrade gates readable until their owners answer them.
    const ref = await route.open(
      gate.id,
      ask,
      ask ? '' : askOf(gate.description)
    );
    posted[gate.id] = { channel: route.name, ref };
    opened++;
    await save();
  }
  const openIds = new Set(open.map((gate) => gate.id));
  for (const [id, { channel: name, ref }] of Object.entries(posted)) {
    const channel = byName.get(name);
    if (!channel) {
      console.error('inbox %s: channel %s is not configured', id, name);
      continue;
    }
    if (!openIds.has(id)) {
      // Answered elsewhere: retire it so the channel only holds real asks.
      await channel.retire(ref);
    } else {
      const reading = await channel.read(ref);
      if (!reading.closed) continue;
      if (!channel.approvers.allows(reading.by)) {
        console.error(
          'inbox %s closed by %s, not an approver: reopened',
          id,
          reading.by ?? 'unknown'
        );
        await channel.reopen(ref);
        continue;
      }
      const { answer, outcome } = answerOf(
        asks.get(id),
        reading,
        id,
        channel.approvers
      );
      await resolve(
        id,
        answer,
        `Closed ${reading.at ?? new Date().toISOString()}. Check ${reading.link} for the current decision before acting.`,
        outcome
      );
      answered++;
    }
    delete posted[id];
    await save();
  }
  return [opened, answered];
}
