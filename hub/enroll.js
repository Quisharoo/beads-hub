import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { authenticate } from './automation.js';
import { mountCli } from './cli.js';
import {
  bearerToken,
  clientAddress,
  createGatewayApp,
  createGatewayServer
} from './http.js';
import { ACTOR } from './tools.js';

/** @import { Express } from 'express' */

const privateSockets = new WeakSet();

/**
 * Serve runs as root. The service umask and private directory prevent
 * unrelated local users from supplying trusted proxy headers.
 *
 * @param {Express} app
 * @param {string} directory
 */
export async function listenPrivate(app, directory) {
  const path = join(directory, 'serve.sock');
  const existing = await lstat(path).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing?.isSocket()) await rm(path);
  const server = createGatewayServer(app);
  server.on('connection', (socket) => privateSockets.add(socket));
  return server.listen(path);
}

const settings = z.object({
  host: z.string().regex(/^[a-z0-9][a-z0-9.-]+$/),
  owner: z.string().min(1)
});
const scripts = new URL('../scripts/', import.meta.url);
const assets = [
  'beads-attribution.py',
  'beads-read.py',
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
      .send(
        [
          client.actor,
          project,
          ...client.tools,
          ...(req.query.versions === '1'
            ? ['core=' + app.locals.coreVersion]
            : [])
        ].join(' ')
      );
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
  app.locals.coreVersion = privateApp.locals.coreVersion;
  identityRoute(app, directory, project);
  mountCli(app, directory, project);
  app.get(['/install', '/install/v2'], async (req, res) => {
    const template = await readFile(new URL('install.sh', scripts), 'utf8');
    const binary = await readFile(
      new URL('install-binary.sh', scripts),
      'utf8'
    );
    const wrapper = await readFile(
      new URL('install-wrapper.sh', scripts),
      'utf8'
    );
    const manifest = await Promise.all(
      assets.map(async (file) => {
        const bytes = await readFile(new URL(file, scripts));
        return createHash('sha256').update(bytes).digest('hex') + '  ' + file;
      })
    );
    res.type('text').send(
      template
        .replace('# CLIENT_DIGESTS', manifest.join('\n'))
        .replace('# INSTALL_WRAPPER', () => wrapper)
        .replace(
          'HUB_HOST_PLACEHOLDER',
          req.path === '/install' ? host : '${BEADS_HUB_HOST:-}'
        )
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
  /** @type {Map<string,{digest:string,actor:string,source:string,created:number,expires:number,failure?:string,busy?:boolean}>} */
  const pending = new Map();
  app.post('/enroll/status', (_req, res) => {
    res.set('Cache-Control', 'no-store').type('text');
    const digest = res.locals.raw_body.toString('utf8');
    for (const entry of pending.values()) {
      if (entry.digest !== digest || entry.expires <= now()) continue;
      if (entry.failure) return res.status(409).send(entry.failure);
      return res.status(202).send('Waiting for owner approval.');
    }
    return res
      .status(410)
      .send('Request expired or no longer pending. Rerun the installer.');
  });
  app.post('/enroll', async (req, res) => {
    res.set('Cache-Control', 'no-store').type('text');
    const digest = res.locals.raw_body.toString('utf8');
    const proposed = req.get('X-Beads-Client');
    if (!/^[a-f0-9]{64}$/.test(digest))
      return res
        .status(400)
        .send('Invalid key digest. Download the current installer.');
    if (
      proposed !== undefined &&
      (!ACTOR.test(proposed) || proposed === 'constructor')
    )
      return res
        .status(400)
        .send(
          'Invalid machine name. Set BEADS_CLIENT_NAME to a short hostname.'
        );
    if (proposed) {
      const registry = JSON.parse(
        await readFile(join(directory, 'cli.json'), 'utf8')
      );
      if (
        /^(cloud-|oauth-)/i.test(proposed) ||
        Object.keys(registry).some(
          (name) => name.toLowerCase() === proposed.toLowerCase()
        )
      )
        return res
          .status(409)
          .send(
            'Name reserved or already registered. Choose another BEADS_CLIENT_NAME.'
          );
    }
    const source = clientAddress(req);
    for (const [id, entry] of pending) {
      if (!entry.busy && entry.expires <= now()) pending.delete(id);
      else if (entry.digest === digest) {
        if (
          entry.busy ||
          (!entry.failure && (!proposed || proposed === entry.actor))
        )
          return res.send(origin + '/approve/' + id);
        pending.delete(id);
      }
    }
    if ([...pending.values()].filter((e) => e.source === source).length >= 3)
      return res
        .status(429)
        .send('Too many pending requests from this network.');
    if (pending.size >= 256) {
      const oldest = [...pending].find(([, entry]) => !entry.busy);
      if (!oldest) return res.sendStatus(429);
      pending.delete(oldest[0]);
    }
    const id = randomBytes(16).toString('hex');
    pending.set(id, {
      digest,
      actor: proposed ?? 'client-' + id.slice(0, 12),
      source,
      created: now(),
      expires: now() + 600000
    });
    return res.send(origin + '/approve/' + id);
  });
  privateApp.all('/approve/:id', async (req, res) => {
    // The TCP listener is still used for bearer-authorized automation.
    if (!privateSockets.has(req.socket)) return res.sendStatus(403);
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; frame-ancestors 'none'; form-action 'self'",
      // Browsers send `Origin: null` on form posts under no-referrer, which
      // fails the origin check below. same-origin keeps the real origin.
      'Referrer-Policy': 'same-origin'
    });
    // Serve rewrites Host on Unix backends and sets the original authority
    // itself. Only trust this header on the private socket checked above.
    const authority = req.headersDistinct['x-forwarded-host'];
    if (authority?.length !== 1 || authority[0] !== host + ':10000')
      return res
        .status(403)
        .send(
          'Wrong approval host. Open the original private link on Tailscale.'
        );
    if (req.get('tailscale-user-login') !== owner)
      return res
        .status(403)
        .send(
          'Owner identity required. Open this link on the owner’s signed-in Tailscale device.'
        );
    const id = req.params.id;
    const entry = pending.get(id);
    if (!entry || entry.failure || entry.busy || entry.expires <= now())
      return res
        .status(410)
        .send(
          'Approval expired, used or replaced. Rerun the installer to check access or request a new link.'
        );
    const { actor, digest } = entry;
    if (req.method === 'GET')
      return res
        .type('html')
        .send(
          `<meta name="viewport" content="width=device-width"><h1>Connect ${actor}?</h1><p>Requested at ${new Date(entry.created).toISOString()} from ${entry.source}</p><p>Match this code to your installer: <strong>${digest.slice(0, 12)}</strong>. Only approve a machine you requested. It can read and update shared tasks and memories, including closing tasks. No delete or sweep.</p><form method="post"><button>Approve ${actor}</button></form>`
        );
    if (req.method !== 'POST' || req.get('origin') !== origin)
      return res
        .status(403)
        .send(
          'Invalid form origin or method. Reopen the original link and submit in the same browser.'
        );
    entry.busy = true;
    try {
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
    } catch (error) {
      const duplicate =
        error instanceof Error && error.message.includes('duplicate client');
      entry.busy = false;
      entry.failure = duplicate
        ? 'Name or key already registered. Rerun with a unique BEADS_CLIENT_NAME. Existing access is unchanged.'
        : 'Could not save approval. Ask the operator to check the registry and retry installation.';
      return res.status(duplicate ? 409 : 503).send(entry.failure);
    }
    pending.delete(id);
    return res
      .type('text')
      .send('Approved ' + actor + '. Rerun the installer if it exited.');
  });
  return app;
}
