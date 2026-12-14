import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { renderSVG } from 'uqr';
import { z } from 'zod';
import { ACTOR } from './tools.js';

const style = `.qr{max-width:16rem}.ask{white-space:pre-wrap}body{font:1rem/1.5 system-ui;margin:auto;padding:1rem;max-width:38rem;color:#17283b;overflow-wrap:anywhere}h2{font-size:1.2rem;margin:1.6rem 0 .4rem}ul{padding:0;list-style:none}li,fieldset,details{margin:.65rem 0;padding:.8rem;border:1px solid #c9d6de;border-radius:.7rem}hr{display:none}strong{font: bold 1.2rem monospace}summary,a,label,button{cursor:pointer;display:block;padding:.65rem 0}button,input{font:inherit}button{background:#115c54;color:white;border:0;border-radius:.55rem;width:100%;margin:.4rem 0}button[value=deny],button[value=revoke]{background:#922942}input[type=checkbox]{width:1.2rem;height:1.2rem;vertical-align:middle;margin-right:.6rem}input[readonly]{-webkit-user-select:all;user-select:all;width:95%;padding:.4rem}`;
export const ownerStyleHash = createHash('sha256')
  .update(style)
  .digest('base64');
export const ownerHead = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Beads Hub</title><style>${style}</style>`;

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
/** @param {string} directory */
async function topic(directory) {
  const value = (await optional(join(directory, 'ntfy-topic')))?.trim();
  if (value && !/^[a-f0-9]{48}$/.test(value)) throw new Error('Invalid topic');
  return value;
}
/**
 * The only sender to ntfy.sh. The message leaves the host, so it must stay
 * generic. Resolves false when alerts are off, and throws when one is not
 * accepted.
 *
 * @param {string} directory
 * @param {string} adminUrl
 * @param {string} message
 * @param {typeof fetch} [send]
 */
export async function push(directory, adminUrl, message, send = fetch) {
  const name = await topic(directory);
  if (!name) return false;
  const result = await send('https://ntfy.sh/' + name, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { Cache: 'no', Click: adminUrl },
    body: message
  });
  await result.body?.cancel();
  if (!result.ok) throw new Error('ntfy refused the alert: ' + result.status);
  return true;
}
/**
 * @param {string} directory
 * @param {string} adminUrl
 * @param {typeof fetch} [send]
 * @param {()=>number} [now]
 */
export function notifications(
  directory,
  adminUrl,
  send = fetch,
  now = Date.now
) {
  const file = join(directory, 'ntfy-topic');
  let next = 0;
  let status = '';
  /** @param {boolean} [test] */
  async function notify(test = false) {
    if (!test && now() < next) return;
    if (!test) next = now() + 60000;
    try {
      const message = test ? 'Beads Hub test alert.' : 'Approval waiting';
      if (await push(directory, adminUrl, message, send))
        status = 'Accepted by ntfy';
    } catch {
      status = 'Delivery failed. Check the pending list.';
    }
  }
  return {
    notify,
    async panel() {
      const name = await topic(directory);
      const link = 'ntfy://ntfy.sh/' + name;
      return name
        ? `<a href="${link}">Subscribe on this phone</a><p>Or scan with a phone that supports ntfy links. Keep this code private.</p><div class="qr">${renderSVG(link, { border: 4 })}</div><details><summary>Link didn’t open? Manual setup on ntfy.sh</summary><input readonly size="22" aria-label="Topic" value="${name}"></details><p>${status}</p><form method="post"><button name="action" value="test">Send test alert</button></form>`
        : `<p>Off. Enabling sends generic alerts through ntfy.sh. Only the private admin link is included. Codes stay private.</p><form method="post"><button name="action" value="enable">Enable ntfy.sh</button></form>`;
    },
    async enable() {
      await writeFile(file, randomBytes(24).toString('hex') + '\n', {
        mode: 0o600,
        flag: 'wx'
      });
      next = 0;
    }
  };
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
 * @param {ReturnType<typeof notifications>} alerts
 * @param {()=>{id:string,actor:string,kind:string,code:string}[]} pending
 * @param {(id:string)=>boolean} deny
 * @param {()=>Promise<{id:string,description?:string}[]>} gates - Open human gates.
 * @param {()=>Promise<{actor:string,seen?:string}[]>} [behind] - Machines on another client.
 */
export function administration(
  directory,
  spaces,
  alerts,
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
   */
  async function handle(req, res) {
    if (req.method === 'POST') {
      const form = new URLSearchParams(res.locals.raw_body.toString('utf8'));
      const action = form.get('action');
      if (action === 'test') await alerts.notify(true);
      else if (action === 'enable') await alerts.enable();
      else if (action === 'deny') {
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
    return res
      .type('html')
      .send(
        `${ownerHead}<h1>Beads Hub</h1><h2>Waiting on you</h2><ul>${waiting}</ul><h2>Machines behind</h2><p>Each updates itself at its next agent session.</p><ul>${lagging}</ul><h2>Pending</h2><p>Match the code on the requesting device before approving.</p><ul>${requests || '<li>None pending</li>'}</ul><a href="/admin">Refresh</a><h2>Spaces</h2><ul>${boards}</ul><h2>Saved grants</h2><p>Each space also limits which tools are available.</p>${rows || 'None'}<h2>Phone alerts</h2>${await alerts.panel()}`
      );
  }
  return {
    handle,
    /** @param {OAuthAdmin} store */ attach(store) {
      oauth = store;
    }
  };
}
