import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstat, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { administration, ownerHead, ownerStyleHash } from './admin.js';
import { authenticate } from './automation.js';
import { cliTools, mountCli, mountSpaceCli, spaceScopes } from './cli.js';
import { clientsBehind, recordClient } from './clients.js';
import { openHumanGates } from './gates.js';
import {
  bearerToken,
  clientAddress,
  createGatewayApp,
  createGatewayServer
} from './http.js';
import { ACTOR, workTools } from './tools.js';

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
  'beads-task-hook'
];

const releaseFiles = [
  'install.sh',
  'install-binary.sh',
  'install-wrapper.sh',
  ...assets
];

/**
 * One digest over every client file. The installed bdh keeps the digest it
 * was built from, so health can tell a machine its wrapper is out of date.
 */
export async function clientRelease() {
  const hash = createHash('sha256');
  for (const file of releaseFiles) {
    const bytes = await readFile(new URL(file, scripts), 'utf8');
    // The setup script pins the installer, which embeds this digest. Hash it
    // without that pin, as refresh-installer.js does, to avoid a cycle.
    hash
      .update(file + '\0')
      .update(bytes.replace(/(?<=^digest = ")[a-f0-9]{64}/m, '0'.repeat(64)));
  }
  return hash.digest('hex');
}

/** @param {string} [host] */
export async function renderInstaller(host = '${BEADS_HUB_HOST:-}') {
  const template = await readFile(new URL('install.sh', scripts), 'utf8');
  const binary = await readFile(new URL('install-binary.sh', scripts), 'utf8');
  const wrapper = (
    await readFile(new URL('install-wrapper.sh', scripts), 'utf8')
  ).replace('CLIENT_RELEASE_PLACEHOLDER', await clientRelease());
  const manifest = await Promise.all(
    assets.map(async (file) => {
      const bytes = await readFile(new URL(file, scripts));
      return createHash('sha256').update(bytes).digest('hex') + '  ' + file;
    })
  );
  return template
    .replace('# CLIENT_DIGESTS', manifest.join('\n'))
    .replace('# INSTALL_WRAPPER', () => wrapper)
    .replace('HUB_HOST_PLACEHOLDER', host)
    .replace('# INSTALL_BINARY', () => binary);
}

/**
 * @param {Express} app
 * @param {string} directory
 * @param {string} project
 * @param {{name: string, tools: string[]}[]} [spaces] - Custom spaces, which
 * version 3 clients list in bdh health with whether this machine may use them.
 */
export function identityRoute(app, directory, project, spaces = []) {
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
    // Machines report their client so the admin page can list those behind.
    await recordClient(directory, client.actor, req.query.client).catch(
      () => {}
    );
    return res.type('text').send(
      [
        client.actor,
        project,
        ...client.tools,
        ...(req.query.versions === '3'
          ? spaces.map(
              (space) =>
                'space=' +
                space.name +
                ':' +
                (spaceScopes(client.grants?.[space.name], space.tools).length
                  ? 'yes'
                  : 'no')
            )
          : []),
        // Version 1 clients parse everything after core= as the version.
        ...(['1', '2', '3'].includes(String(req.query.versions))
          ? ['core=' + app.locals.coreVersion]
          : []),
        ...(req.query.versions === '2' || req.query.versions === '3'
          ? ['client=' + (await clientRelease())]
          : [])
      ].join(' ')
    );
  });
}

/**
 * Owner-written conventions (labels, priorities, areas) for this hub. Agents
 * read them with `bdh conventions` before filing work.
 *
 * @param {Express} app
 * @param {string} directory
 */
export function conventionsRoute(app, directory) {
  app.get('/conventions', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (
      !(await authenticate(join(directory, 'cli.json'), bearerToken(req), true))
    )
      return res
        .status(401)
        .send(
          'Invalid CLI credential. Rerun the installer or ask the owner to restore access.'
        );
    const text = await readFile(
      join(directory, 'conventions.md'),
      'utf8'
    ).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (text === undefined)
      return res.status(404).type('text').send(NO_CONVENTIONS);
    return res.type('text/markdown').send(text);
  });
}

export const NO_CONVENTIONS =
  'This hub publishes no conventions. Ask the owner to add conventions.md to the hub config directory.\n';

/**
 * The client guide with this hub's DNS name filled in, so the owner can hand
 * out one link instead of a name, a guide and a convention list.
 *
 * @param {string} host
 */
export async function renderJoin(host) {
  const guide = await readFile(
    new URL('../docs/client.md', import.meta.url),
    'utf8'
  );
  return guide.replaceAll('hub.example.test', host);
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
 * @param {Record<string,string[]>} [spaces]
 * @param {import('./cli.js').CliSpace[]} [custom] - Custom spaces, served
 * here as on the private listener, for machines that use this endpoint.
 */
export function enrollment(
  privateApp,
  directory,
  project,
  config,
  now = Date.now,
  spaces = { work: workTools },
  custom = []
) {
  const { host, owner } = settings.parse(config);
  const origin = 'https://' + host + ':10000';
  const app = createGatewayApp();
  app.locals.coreVersion = privateApp.locals.coreVersion;
  identityRoute(app, directory, project, custom);
  conventionsRoute(app, directory);
  mountCli(app, directory, project);
  for (const space of custom) mountSpaceCli(app, directory, space);
  app.get('/join', async (req, res) => {
    res.type('text/markdown').send(await renderJoin(host));
  });
  app.get(['/install', '/install/v2'], async (req, res) => {
    res
      .type('text')
      .send(await renderInstaller(req.path === '/install' ? host : undefined));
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
  /** @typedef {{digest:string,actor:string,source:string,kind:string,space?:string,created:number,expires:number,failure?:string,busy?:boolean,approved?:string[]}} Entry */
  /** @type {Map<string,Entry>} */
  const pending = new Map();
  const admin = administration(
    directory,
    spaces,
    () =>
      [...pending]
        .filter(([, e]) => !e.failure && !e.busy && e.expires > now())
        .map(([id, e]) => ({
          id,
          actor: e.actor,
          kind: e.kind + (e.approved ? ' approved, awaiting exchange' : ''),
          code: e.digest.slice(0, 12)
        })),
    (id) => !pending.get(id)?.busy && pending.delete(id),
    () => openHumanGates(directory),
    async () => clientsBehind(directory, await clientRelease())
  );
  /**
   * Queues a request for the owner, or says why not. A full queue refuses new
   * requests rather than dropping waiting ones, so a flood cannot push out an
   * approval the owner is about to give.
   *
   * @param {Omit<Entry,'created'|'expires'>} request
   * @returns {{url: string} | {reason: string}}
   */
  function enqueue(request) {
    for (const [id, e] of pending)
      if (!e.busy && e.expires <= now()) pending.delete(id);
    if (
      [...pending.values()].filter((e) => e.source === request.source).length >=
      3
    )
      return { reason: 'Too many pending requests from this network.' };
    if (pending.size >= 256)
      return {
        reason: 'The hub has too many pending requests. Retry in a few minutes.'
      };
    const id = randomBytes(16).toString('hex');
    pending.set(id, { ...request, created: now(), expires: now() + 600000 });
    return { url: origin + '/approve/' + id };
  }
  /** @type {import('./public.js').Approval} */
  const approval = {
    start(source, digest, space) {
      if (!Object.hasOwn(spaces, space)) return;
      const queued = enqueue({
        source,
        digest,
        space,
        kind: 'oauth',
        actor: 'oauth-' + randomBytes(12).toString('hex')
      });
      return 'url' in queued ? queued.url : undefined;
    },
    consume(digest) {
      for (const [id, e] of pending) {
        if (e.kind !== 'oauth' || e.digest !== digest || e.expires <= now())
          continue;
        if (!e.approved) return { url: origin + '/approve/' + id };
        pending.delete(id);
        return { actor: e.actor, tools: e.approved };
      }
    }
  };
  app.post('/enroll/status', (_req, res) => {
    res.set('Cache-Control', 'no-store').type('text');
    const digest = res.locals.raw_body.toString('utf8');
    for (const entry of pending.values()) {
      if (entry.digest !== digest || entry.expires <= now()) continue;
      if (entry.kind === 'oauth' && entry.approved) return res.send('Approved');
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
    const kind = req.get('X-Beads-Kind') ?? 'machine';
    if (!['machine', 'cloud', 'person', 'agent', 'app'].includes(kind))
      return res.sendStatus(400);
    const proposed =
      kind === 'cloud'
        ? 'cloud-' + digest.slice(0, 12)
        : req.get('X-Beads-Client');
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
    // Only the fixed prefixes are refused here. A name someone already
    // registered is queued like any other, so this unauthenticated route never
    // says which names exist; approving it fails instead (register.sh).
    if (proposed && kind !== 'cloud' && /^(cloud-|oauth-)/i.test(proposed))
      return res
        .status(400)
        .send(
          'Names starting cloud- or oauth- are reserved. Choose another BEADS_CLIENT_NAME.'
        );
    const source = clientAddress(req);
    for (const [id, entry] of pending) {
      if (!entry.busy && entry.expires <= now()) pending.delete(id);
      else if (entry.kind !== 'oauth' && entry.digest === digest) {
        if (
          entry.busy ||
          (!entry.failure &&
            entry.kind === kind &&
            (!proposed || proposed === entry.actor))
        )
          return res.send(origin + '/approve/' + id);
        pending.delete(id);
      }
    }
    const queued = enqueue({
      source,
      digest,
      kind,
      actor: proposed ?? kind + '-' + randomBytes(6).toString('hex')
    });
    // 429 for both refusals: the pinned installer prints its body and stops.
    if ('url' in queued) return res.send(queued.url);
    return res.status(429).set('Retry-After', '60').send(queued.reason);
  });
  privateApp.all(['/admin', '/approve/:id'], async (req, res) => {
    // The TCP listener is still used for bearer-authorized automation.
    if (!privateSockets.has(req.socket)) return res.sendStatus(403);
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${ownerStyleHash}'; frame-ancestors 'none'; form-action 'self'`,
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
    if (req.path === '/admin') {
      if (
        req.method !== 'GET' &&
        (req.method !== 'POST' || req.get('origin') !== origin)
      )
        return res.sendStatus(403);
      return admin.handle(req, res);
    }
    const id = req.params.id;
    const entry = pending.get(id);
    if (
      !entry ||
      entry.approved ||
      entry.failure ||
      entry.busy ||
      entry.expires <= now()
    )
      return res
        .status(410)
        .send(
          'Approval expired, used or replaced. Rerun the installer to check access or request a new link.'
        );
    const { actor, digest } = entry;
    const cli = entry.kind === 'machine' || entry.kind === 'cloud';
    const choices = entry.space
      ? { [entry.space]: spaces[entry.space] }
      : cli
        ? { work: cliTools }
        : spaces;
    const fields = Object.entries(choices)
      .map(
        ([name, tools]) =>
          `<fieldset><legend>${name}</legend>${tools.map((tool) => `<label><input type="checkbox" name="${name}" value="${tool}" ${cli || entry.space ? 'checked' : ''}>${tool}</label> `).join('')}</fieldset>`
      )
      .join('');
    if (req.method === 'GET')
      return res
        .type('html')
        .send(
          `${ownerHead}<a href="/admin">Back to pending requests</a><h1>Connect ${actor}?</h1><p>Requested at ${new Date(entry.created).toISOString()} from ${entry.source}</p><p>Match this code to your ${entry.kind}: <strong>${digest.slice(0, 12)}</strong>. Only approve requests you initiated. Selected tools may read or change data. No delete or sweep.</p><form method="post">${fields}<button>Approve ${actor}</button></form>`
        );
    if (req.method !== 'POST' || req.get('origin') !== origin)
      return res
        .status(403)
        .send(
          'Invalid form origin or method. Reopen the original link and submit in the same browser.'
        );
    const form = new URLSearchParams(res.locals.raw_body.toString('utf8'));
    const grants = Object.fromEntries(
      Object.entries(choices).map(([name, tools]) => [
        name,
        tools.filter((tool) => form.getAll(name).includes(tool))
      ])
    );
    if (!Object.values(grants).some((tools) => tools.length))
      return res.status(400).send('Select at least one tool.');
    if (entry.space) {
      entry.approved = grants[entry.space];
      return res.send(
        'Approved. Return to the connector to review consent. It will update automatically.'
      );
    }
    entry.busy = true;
    try {
      await promisify(execFile)(
        'bash',
        [
          new URL('register.sh', import.meta.url).pathname,
          directory,
          actor,
          digest,
          JSON.stringify({
            kind: entry.kind,
            tools: cli ? grants.work : [],
            grants: cli ? {} : grants
          })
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
  return Object.assign(app, { approval, admin });
}
