import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { homeSpace } from './home-space.js';
import { count, html, layout, when } from './page.js';
import { ACTOR } from './tools.js';

/**
 * What the owner pastes to a new agent. It names only this hub's public join
 * link and the steps the guide there runs, so it carries no key, token or
 * approval: the agent makes its own key and the owner still matches its code.
 *
 * @param {string} host
 * @param {boolean} [privateCa]
 */
export function agentInvite(host, privateCa = false) {
  const link = 'https://' + host + '/join';
  return [
    'Join my Dibs task list.',
    ...(privateCa
      ? [
          'This hub uses a private certificate authority. I will send you its CA file and SHA-256 separately; fetch the link with `curl --cacert <CA file>`.'
        ]
      : []),
    `1. Open ${link} and run its first install block. You need no key or token from me.`,
    '2. It stops with a `status=pending` line. Send me that line, then wait while I match the code and approve.',
    `3. Run the same block again, then run \`dibs ready --limit 1\` and tell me the task it lists.`,
    `If a download is blocked, ask me to allow ${host}, github.com and release-assets.githubusercontent.com in your network settings.`
  ].join('\n');
}
/**
 * Copies the invite. Served inline on /admin and allowed by its CSP hash; it
 * makes no requests. Without it the invite is still selectable text.
 */
export const inviteScript = `const text=document.getElementById('invite');const statusLine=document.getElementById('invite-status');document.getElementById('invite-copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(text.textContent);statusLine.textContent='Copied. Paste it to the agent.';}catch{getSelection().selectAllChildren(text);statusLine.textContent='Copying was blocked. The invite is selected: copy it by hand.';}});`;
export const inviteScriptHash = createHash('sha256')
  .update(inviteScript)
  .digest('base64');

/** @typedef {{actor:string,label?:string,grants:Record<string,string[]>,kind:string,version:string}} Access */
/** @typedef {{list:()=>Access[],revoke:(actor:string)=>boolean}} OAuthAdmin */
/** @param {string} path */
async function optional(path) {
  return readFile(path, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
}
const registry = z.record(
  z.string().regex(ACTOR),
  z.object({
    kind: z.string().optional(),
    tools: z.array(z.string()),
    grants: z.record(z.string(), z.array(z.string())).optional()
  })
);
/**
 * @param {string} directory
 * @param {Record<string,string[]>} spaces
 * @param {()=>{id:string,actor:string,kind:string,code:string}[]} pending
 * @param {(id:string)=>boolean} deny
 * @param {()=>Promise<{id:string,description?:string}[]>} gates - Open human gates.
 * @param {()=>Promise<{actor:string,seen?:string}[]>} [behind] - Machines on another client.
 */
export function administration(
  directory,
  spaces,
  pending,
  deny,
  gates,
  behind = async () => []
) {
  /** @type {OAuthAdmin|undefined} */
  let oauth;
  const files = ['cli', 'automation', homeSpace];
  /** @returns {Promise<Access[]>} */
  async function access() {
    const rows = oauth?.list() ?? [];
    for (const kind of files) {
      const data = await optional(join(directory, kind + '.json'));
      if (data === undefined) continue;
      const version = createHash('sha256').update(data).digest('hex');
      for (const [actor, rule] of Object.entries(
        registry.parse(JSON.parse(data))
      )) {
        const grants =
          kind === 'cli' && !rule.tools.length
            ? (rule.grants ?? {})
            : {
                [kind === homeSpace
                  ? homeSpace
                  : kind === 'cli'
                    ? 'work CLI'
                    : 'work']: rule.tools
              };
        rows.push({ kind, label: rule.kind, actor, grants, version });
      }
    }
    return rows;
  }
  /**
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {boolean} [passkeys] - Show the Passkeys link (owner-key hubs).
   * @param {{text:string,note?:string}} [invite] - The agent invite, from
   * agentInvite. The page then needs inviteScriptHash in its CSP.
   */
  async function handle(req, res, passkeys = false, invite) {
    if (req.method === 'POST') {
      const form = new URLSearchParams(res.locals.raw_body.toString('utf8'));
      const action = form.get('action');
      if (action === 'deny') {
        if (!deny(form.get('id') ?? '')) return res.sendStatus(410);
      } else if (action === 'revoke' && form.get('confirm') === 'yes') {
        const row = (await access()).find(
          (r) =>
            r.kind === form.get('kind') &&
            r.actor === form.get('actor') &&
            r.version === form.get('version')
        );
        if (!row) return res.sendStatus(409);
        if (row.kind === 'oauth') {
          if (!oauth?.revoke(row.actor)) return res.sendStatus(409);
        } else if (files.includes(row.kind)) {
          await promisify(execFile)(
            'bash',
            [
              new URL('revoke.sh', import.meta.url).pathname,
              directory,
              row.kind,
              row.actor,
              row.version
            ],
            { timeout: 10000 }
          );
        } else return res.sendStatus(400);
      } else return res.sendStatus(400);
      return res.redirect(303, '/admin');
    }
    const empty = (/** @type {string} */ text) =>
      `<li class="empty">${text}</li>`;
    const gateRows = await gates().then(
      (list) =>
        list
          .map(
            (g) =>
              `<li><span class="dot wait" aria-hidden="true"></span><div class="grow"><p class="title">${html(g.id)}</p><p class="ask">${html(g.description ?? '')}</p><p class="meta">Answer any agent, or run <code>dibs gate resolve ${html(g.id)}</code></p></div></li>`
          )
          .join('') || empty('Nothing waiting'),
      () => empty('Could not read gates. Run <code>dibs gate list</code>.')
    );
    const lagging = await behind().then(
      (list) =>
        list
          .map(
            (m) =>
              `<li><span class="dot idle" aria-hidden="true"></span><div class="grow"><p class="title">${html(m.actor)}</p><p class="meta">${m.seen ? 'last reported ' + (Number.isNaN(Date.parse(m.seen)) ? html(m.seen) : when(Date.parse(m.seen))) : 'not reported yet'}</p></div></li>`
          )
          .join('') || empty('All machines current'),
      () => empty('Could not read client versions.')
    );
    const waiting = pending();
    const requests = waiting
      .map(
        (e) =>
          `<li><span class="dot${e.kind.includes(' ') ? '' : ' wait'}" aria-hidden="true"></span><div class="grow"><a class="title" href="/approve/${html(e.id)}">${html(e.actor)}</a><p class="meta">${html(e.kind)} · code <code>${html(e.code)}</code></p></div><div class="side"><a class="btn go small" href="/approve/${html(e.id)}">Review</a><form method="post"><input type="hidden" name="id" value="${html(e.id)}"><button class="textbtn small" name="action" value="deny">Deny</button></form></div></li>`
      )
      .join('');
    const boards = Object.entries(spaces)
      .map(
        ([name, tools]) =>
          `<li><div class="grow"><p class="title">${html(name)}</p><p class="meta">${html(tools.join(', '))}</p></div></li>`
      )
      .join('');
    const saved = await access();
    const rows = saved
      .map(({ actor, kind, label, grants, version }) => {
        const scopes = Object.entries(grants)
          .filter(([, tools]) => tools.length)
          .map(
            ([name, tools]) =>
              `<p class="meta"><b>${html(name)}</b> · ${count(tools.length, 'tool')}: ${html(tools.join(', '))}</p>`
          )
          .join('');
        const total = Object.values(grants).flat().length;
        return `<details class="row"><summary><span class="t"><span class="dot" aria-hidden="true"></span>${html(actor)}</span><span class="s">${html(label ?? kind)} · ${count(total, 'tool')}</span><span class="more" aria-hidden="true">•••</span></summary><div class="body">${scopes}<form method="post"><input type="hidden" name="kind" value="${html(kind)}"><input type="hidden" name="actor" value="${html(actor)}"><input type="hidden" name="version" value="${html(version)}"><label class="confirm"><input type="checkbox" required name="confirm" value="yes">Remove all access for ${html(actor)}</label><button class="textbtn small" name="action" value="revoke">Revoke access</button></form></div></details>`;
      })
      .join('');
    const inviting = invite
      ? `<details class="card"${waiting.length ? '' : ' open'}><summary><h2>Invite an agent</h2></summary><p>Paste this to a new agent. It holds no key or token: you still match its code and approve it here.${invite.note ? ' ' + html(invite.note) : ''}</p><p class="ask" id="invite">${html(invite.text)}</p><button id="invite-copy" type="button">Copy invite for an agent</button><p id="invite-status" role="status"></p></details>`
      : '';
    return res.type('html').send(
      layout({
        title: 'Requests',
        nav: { current: 'admin', passkeys },
        script: invite ? inviteScript : undefined,
        body: `<h1>Requests</h1><h2>Waiting to connect <span class="pill gray">${waiting.length}</span></h2><p class="meta">Check the code on the requesting device before you approve.</p><ul class="rows">${requests || empty('None pending')}</ul><p><a class="back" href="/admin">Refresh</a></p>${inviting}<h2>Needs your answer</h2><ul class="rows">${gateRows}</ul><h2>Machines behind</h2><p class="meta">Each updates itself at its next bdh command.</p><ul class="rows">${lagging}</ul><h2>Spaces</h2><ul class="rows">${boards || empty('None')}</ul><h2>Saved access <span class="pill gray">${saved.length}</span></h2><p class="meta">A space also limits which tools a grant can use.</p><div class="rows">${rows || '<p class="meta">None</p>'}</div>`
      })
    );
  }
  return {
    handle,
    /** @param {OAuthAdmin} store */ attach(store) {
      oauth = store;
    }
  };
}
