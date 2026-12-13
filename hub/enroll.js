import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { authenticate } from './automation.js';
import { mountCli } from './cli.js';
import { bearerToken, createGatewayApp } from './http.js';

/** @import { Express } from 'express' */

const settings = z.object({
  host: z.string().regex(/^[a-z0-9][a-z0-9.-]+$/),
  owner: z.string().min(1)
});
const scripts = new URL('../scripts/', import.meta.url);
const assets = [
  'beads-attribution.py',
  'beads-agent-setup.js',
  'beads-task-hook',
  'beads-close-merged'
];

/**
 * @param {Express} app
 * @param {string} directory
 * @param {string} project
 */
export function identityRoute(app, directory, project) {
  app.get('/identity', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const client = await authenticate(
      join(directory, 'cli.json'),
      bearerToken(req),
      true
    );
    if (!client)
      return res
        .status(401)
        .send(
          'Invalid CLI credential. Rerun the installer or ask the owner to restore access.'
        );
    return res
      .type('text')
      .send([client.actor, project, ...client.tools].join(' '));
  });
}

/**
 * The public listener never mounts automation or the approval handler.
 * Only tailnet Serve may proxy the private listener.
 *
 * @param {Express} privateApp
 * @param {string} directory
 * @param {string} project
 * @param {unknown} config
 * @param {()=>number} [now]
 */
export function enrollment(
  privateApp,
  directory,
  project,
  config,
  now = Date.now
) {
  const { host, owner } = settings.parse(config);
  const origin = 'https://' + host + ':10000';
  const app = createGatewayApp();
  identityRoute(app, directory, project);
  mountCli(app, directory, project);
  app.get('/install', async (_req, res) => {
    const template = await readFile(new URL('install.sh', scripts), 'utf8');
    const binary = await readFile(
      new URL('install-binary.sh', scripts),
      'utf8'
    );
    const wrapper = await readFile(
      new URL('install-wrapper.sh', scripts),
      'utf8'
    );
    res.type('text').send(
      template
        .replace('# INSTALL_WRAPPER', () => wrapper)
        .replace('HUB_HOST_PLACEHOLDER', host)
        .replace('# INSTALL_BINARY', () => binary)
    );
  });
  app.get('/client/:file', async (req, res) => {
    const file = req.params.file;
    if (!assets.includes(file)) return res.sendStatus(404);
    if (
      !(await authenticate(join(directory, 'cli.json'), bearerToken(req), true))
    )
      return res.sendStatus(401);
    return res
      .type('text')
      .send(await readFile(new URL(file, scripts), 'utf8'));
  });
  /** @type {Map<string,{digest:string,actor:string,expires:number}>} */
  const pending = new Map();
  app.post('/enroll', (_req, res) => {
    const digest = res.locals.raw_body.toString('utf8');
    if (!/^[a-f0-9]{64}$/.test(digest)) return res.sendStatus(400);
    for (const [id, entry] of pending)
      if (entry.expires <= now()) pending.delete(id);
    if (pending.size >= 256) return res.sendStatus(429);
    const id = randomBytes(16).toString('hex');
    pending.set(id, {
      digest,
      actor: 'client-' + id.slice(0, 12),
      expires: now() + 600000
    });
    return res
      .set('Cache-Control', 'no-store')
      .type('text')
      .send(origin + '/approve/' + id);
  });
  privateApp.all('/approve/:id', async (req, res) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; frame-ancestors 'none'; form-action 'self'",
      'Referrer-Policy': 'no-referrer'
    });
    if (
      req.get('host') !== host + ':10000' ||
      req.get('tailscale-user-login') !== owner
    )
      return res.sendStatus(403);
    const id = req.params.id;
    const entry = pending.get(id);
    if (!entry || entry.expires <= now()) return res.sendStatus(410);
    const { actor, digest } = entry;
    if (req.method === 'GET')
      return res
        .type('html')
        .send(
          `<meta name="viewport" content="width=device-width"><h1>Connect ${actor}?</h1><p>Match this code to your installer: <strong>${digest.slice(0, 12)}</strong>. Only approve a machine you requested. It can read and update shared tasks and memories, including closing tasks. No delete or sweep.</p><form method="post"><button>Approve ${actor}</button></form>`
        );
    if (req.method !== 'POST' || req.get('origin') !== origin)
      return res.sendStatus(403);
    pending.delete(id);
    await promisify(execFile)(
      'bash',
      [
        new URL('register.sh', import.meta.url).pathname,
        directory,
        actor,
        digest
      ],
      { timeout: 10000 }
    );
    return res
      .type('text')
      .send('Approved ' + actor + '. The installer will finish automatically.');
  });
  return app;
}
