import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { ACTOR } from './tools.js';

const style = `.ask{white-space:pre-wrap}body{font:1rem/1.5 system-ui;margin:auto;padding:1rem;max-width:38rem;color:#17283b;overflow-wrap:anywhere}h2{font-size:1.2rem;margin:1.6rem 0 .4rem}ul{padding:0;list-style:none}li,fieldset,details{margin:.65rem 0;padding:.8rem;border:1px solid #c9d6de;border-radius:.7rem}hr{display:none}strong{font: bold 1.2rem monospace}summary,a,label,button{cursor:pointer;display:block;padding:.65rem 0}button,input{font:inherit}button{background:#115c54;color:white;border:0;border-radius:.55rem;width:100%;margin:.4rem 0}button[value=deny],button[value=revoke]{background:#922942}input[type=checkbox]{width:1.2rem;height:1.2rem;vertical-align:middle;margin-right:.6rem}`;
export const ownerStyleHash = createHash('sha256')
  .update(style)
  .digest('base64');
export const ownerHead = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Beads Hub</title><style>${style}</style>`;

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
    'Join my Beads Hub.',
    ...(privateCa
      ? [
          'This hub uses a private certificate authority. I will send you its CA file and SHA-256 separately; fetch the link with `curl --cacert <CA file>`.'
        ]
      : []),
    `1. Open ${link} and run its first install block. You need no key or token from me.`,
    '2. It stops with a `status=pending` line. Send me that line, then wait while I match the code and approve.',
    `3. Run the same block again, then run \`bdh ready --limit 1\` and tell me the task it lists.`,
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
/** @param {string} value */
function html(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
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
  const files = ['cli', 'automation', 'household'];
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
                [kind === 'household'
                  ? 'household'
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
   * @param {string} [links] - Extra owner links under the heading.
   * @param {{text:string,note?:string}} [invite] - The agent invite, from
   * agentInvite. The page then needs inviteScriptHash in its CSP.
   */
  async function handle(req, res, links = '', invite) {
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
    const waiting = await gates().then(
      (list) =>
        list
          .map(
            (g) =>
              `<li><b>${html(g.id)}</b><p class="ask">${html(g.description ?? '')}</p><p>Answer any agent, or run <code>bdh gate resolve ${html(g.id)}</code></p></li>`
          )
          .join('') || '<li>Nothing waiting</li>',
      () => '<li>Could not read gates. Run <code>bdh gate list</code>.</li>'
    );
    const lagging = await behind().then(
      (list) =>
        list
          .map(
            (m) =>
              `<li><b>${html(m.actor)}</b> · ${m.seen ? 'last reported ' + html(m.seen) : 'not reported yet'}</li>`
          )
          .join('') || '<li>All machines current</li>',
      () => '<li>Could not read client versions.</li>'
    );
    const requests = pending()
      .map(
        (e) =>
          `<li><a href="/approve/${e.id}">${html(e.actor)} (${html(e.kind)}) · ${e.code}</a><form method="post"><input type="hidden" name="id" value="${e.id}"><button name="action" value="deny">Deny</button></form></li>`
      )
      .join('');
    const boards = Object.entries(spaces)
      .map(
        ([name, tools]) =>
          `<li><b>${html(name)}</b> · ${html(tools.join(', '))}</li>`
      )
      .join('');
    const rows = (await access())
      .map(({ actor, kind, label, grants, version }) => {
        const scopes = Object.entries(grants)
          .filter(([, tools]) => tools.length)
          .map(([name, tools]) => html(name + ' · ' + tools.join(', ')))
          .join('<br>');
        return `<details><summary>${html(actor)} (${html(label ?? kind)})</summary><p>${scopes}</p><form method="post"><input type="hidden" name="kind" value="${kind}"><input type="hidden" name="actor" value="${html(actor)}"><input type="hidden" name="version" value="${version}"><label><input type="checkbox" required name="confirm" value="yes">Remove all access for this entry</label> <button name="action" value="revoke">Revoke</button></form></details><hr>`;
      })
      .join('');
    const inviting = invite
      ? `<h2>Invite an agent</h2><p>Paste this to a new agent. It holds no key or token: you still match its code and approve it here.${invite.note ? ' ' + html(invite.note) : ''}</p><p class="ask" id="invite">${html(invite.text)}</p><button id="invite-copy" type="button">Copy invite for an agent</button><p id="invite-status" role="status"></p><script>${inviteScript}</script>`
      : '';
    return res
      .type('html')
      .send(
        `${ownerHead}<h1>Beads Hub</h1>${links}${inviting}<h2>Waiting on you</h2><ul>${waiting}</ul><h2>Machines behind</h2><p>Each updates itself at its next bdh command.</p><ul>${lagging}</ul><h2>Pending</h2><p>Match the code on the requesting device before approving.</p><ul>${requests || '<li>None pending</li>'}</ul><a href="/admin">Refresh</a><h2>Spaces</h2><ul>${boards}</ul><h2>Saved grants</h2><p>Each space also limits which tools are available.</p>${rows || 'None'}`
      );
  }
  return {
    handle,
    /** @param {OAuthAdmin} store */ attach(store) {
      oauth = store;
    }
  };
}
