import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { bearerToken, createGatewayApp, createGatewayServer } from './http.js';
import { serveMcp } from './mcp.js';
import { html, layout } from './page.js';
import { createSqliteGateway, mountSqliteBeadsApi } from './sqlite-gateway.js';
import { hashToken, openStore } from './store.js';
import {
  ACTOR,
  ToolError,
  invokeTool,
  isTool,
  registerTools,
  workTools
} from './tools.js';

/** @import { Request } from 'express' */
/** @import { DibsStore, StoreEvent } from './store.js' */

const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 256;

const ENROLL_START = z.strictObject({
  actor: z.string().regex(ACTOR),
  token_sha256: z.string().regex(/^[a-f\d]{64}$/),
  spaces: z.array(z.string()).optional()
});

/**
 * Create a self-contained, single-process Dibs v2 hub backed by SQLite (WAL).
 * Replaces Dolt, patched `bd serve`, per-space OS processes, systemd timers,
 * and fragmented dotfiles with one server exposing `/health`, `/v0/beads/*`,
 * `/tools/*`, `/mcp`, `/enroll/*`, and `/admin`.
 *
 * @param {Object} [options]
 * @param {string} [options.dataDir] - Directory for `dibs.sqlite` (omit or `':memory:'` for in-memory).
 * @param {string} [options.ownerKey] - Explicit owner key; generated once on first init if omitted.
 * @param {string} [options.configFile] - Optional `dibs.toml` path to bootstrap spaces, policy, and channels.
 * @param {number} [options.reclaimIntervalMs] - In-process lease expiry interval (0 disables timer).
 * @param {() => number} [options.now]
 * @param {(event: StoreEvent) => void} [options.onEvent]
 */
export function createStandaloneHub(options = {}) {
  const now = options.now ?? Date.now;
  const dbPath =
    !options.dataDir || options.dataDir === ':memory:'
      ? ':memory:'
      : join(options.dataDir, 'dibs.sqlite');
  const store = openStore(dbPath, { now, onEvent: options.onEvent });

  if (options.configFile) {
    store.applyToml(readFileSync(options.configFile, 'utf8'));
  }

  /** @type {string | undefined} */
  let generatedOwnerKey;
  let ownerKeySha256 = /** @type {string | undefined} */ (
    store.getConfig('owner_key_sha256')
  );
  if (options.ownerKey) {
    ownerKeySha256 = hashToken(options.ownerKey);
    store.setConfig('owner_key_sha256', ownerKeySha256);
  } else if (!ownerKeySha256) {
    generatedOwnerKey = randomBytes(24).toString('base64url');
    ownerKeySha256 = hashToken(generatedOwnerKey);
    store.setConfig('owner_key_sha256', ownerKeySha256);
  }

  /** @type {Map<string, {id: string, actor: string, token_sha256: string, code: string, spaces: string[], status: 'pending' | 'approved' | 'denied', expires_at: number}>} */
  const pending = new Map();

  function prunePending() {
    const current = now();
    for (const [id, req] of pending) {
      if (req.expires_at <= current) pending.delete(id);
    }
  }

  /** @param {Request} req */
  function isOwner(req) {
    const token = bearerToken(req);
    if (!token || !ownerKeySha256) return false;
    const digest = createHash('sha256').update(token).digest();
    const expected = Buffer.from(ownerKeySha256, 'hex');
    return (
      expected.length === digest.length && timingSafeEqual(expected, digest)
    );
  }

  /**
   * Resolve bearer auth + session actor attribution for a space.
   *
   * @param {Request} req
   * @param {string} space
   */
  function resolveAuth(req, space) {
    const raw = bearerToken(req) ?? '';
    const match =
      /^([a-f0-9]{64})(?:\.(codex|claude|grok|agy|shell)\.([a-f0-9]{64}))?$/.exec(
        raw
      );
    const token = match ? match[1] : raw;
    const identity = store.authenticateToken(token, true);
    if (!identity) return undefined;
    let actor = identity.actor;
    if (match?.[3]) {
      actor +=
        '/' +
        match[2] +
        '/' +
        createHash('sha256').update(match[3]).digest('hex').slice(0, 12);
    }
    const granted =
      space === 'work' ? identity.tools : (identity.grants[space] ?? []);
    // A space's tool list caps every identity grant, on every route.
    let enabled;
    try {
      enabled = store.getSpace(space).tools;
    } catch {
      return undefined;
    }
    const tools = granted.filter((tool) => enabled.includes(tool));
    return { actor, identity, tools };
  }

  const app = createGatewayApp();

  // ---- Health ----
  app.get('/health', (_req, res) => {
    const spaces = store.listSpaces();
    res.json({
      ok: true,
      engine: 'sqlite-wal',
      version: 'dibs-v2',
      spaces: spaces.map((s) => s.id)
    });
  });

  // ---- Enrollment (12-char match code + interactive poll) ----
  app.post('/enroll/start', (req, res) => {
    prunePending();
    if (pending.size >= MAX_PENDING) {
      res.status(429).json({ error: 'Too many pending enrollment requests.' });
      return;
    }
    let parsed;
    try {
      parsed = ENROLL_START.parse(
        JSON.parse(res.locals.raw_body.toString('utf8'))
      );
    } catch {
      res.status(400).json({ error: 'Invalid enrollment payload.' });
      return;
    }
    const id = randomBytes(16).toString('hex');
    const code = parsed.token_sha256
      .slice(0, 12)
      .toUpperCase()
      .replace(/(.{4})(?=.)/g, '$1-');
    pending.set(id, {
      id,
      actor: parsed.actor,
      token_sha256: parsed.token_sha256.toLowerCase(),
      code,
      spaces: parsed.spaces ?? ['work'],
      status: 'pending',
      expires_at: now() + PENDING_TTL_MS
    });
    res.status(202).json({
      request_id: id,
      match_code: code,
      expires_in: Math.floor(PENDING_TTL_MS / 1000)
    });
  });

  app.get('/enroll/status/:id', (req, res) => {
    prunePending();
    const item = pending.get(req.params.id);
    if (!item) {
      res.status(410).json({ status: 'expired' });
      return;
    }
    if (item.status === 'pending') {
      res.status(202).json({ status: 'pending', match_code: item.code });
      return;
    }
    if (item.status === 'denied') {
      pending.delete(item.id);
      res.status(403).json({ status: 'denied' });
      return;
    }
    pending.delete(item.id);
    res.status(200).json({
      status: 'approved',
      actor: item.actor,
      spaces: store.listSpaces().map((s) => s.id),
      project_id: store.getSpace('work').project_id
    });
  });

  // ---- Owner Admin API & UI (zero dotfile editing) ----
  app.use('/admin/api', (req, res, next) => {
    if (!isOwner(req)) {
      res
        .set('WWW-Authenticate', 'Bearer')
        .status(401)
        .json({ error: 'Owner key required.' });
      return;
    }
    next();
  });

  app.get('/admin/api/overview', (_req, res) => {
    prunePending();
    res.json({
      pending: [...pending.values()].filter((p) => p.status === 'pending'),
      identities: store.listIdentities(),
      spaces: store.listSpaces(),
      config: redactConfig(store.listConfig())
    });
  });

  app.post('/admin/api/enroll/:id/approve', (req, res) => {
    prunePending();
    const item = pending.get(req.params.id);
    if (!item || item.status !== 'pending') {
      res.status(404).json({ error: 'Pending request not found.' });
      return;
    }
    let body = {};
    if (res.locals.raw_body?.length) {
      try {
        body = JSON.parse(res.locals.raw_body.toString('utf8'));
      } catch {
        res.status(400).json({ error: 'Invalid JSON body.' });
        return;
      }
    }
    const opts = z
      .object({
        tools: z.array(z.string()).optional(),
        grants: z.record(z.string(), z.array(z.string())).optional()
      })
      .parse(body);

    store.upsertIdentity({
      actor: item.actor,
      tokenSha256: item.token_sha256,
      tools: opts.tools ?? workTools,
      grants: opts.grants ?? {}
    });
    item.status = 'approved';
    res.json({ approved: true, actor: item.actor, match_code: item.code });
  });

  app.post('/admin/api/enroll/:id/deny', (req, res) => {
    prunePending();
    const item = pending.get(req.params.id);
    if (!item || item.status !== 'pending') {
      res.status(404).json({ error: 'Pending request not found.' });
      return;
    }
    item.status = 'denied';
    res.json({ denied: true, actor: item.actor });
  });

  app.post('/admin/api/identities/:actor/revoke', (req, res) => {
    const revoked = store.revokeIdentity(req.params.actor);
    if (!revoked) {
      res.status(404).json({ error: 'Identity not found.' });
      return;
    }
    res.json({ revoked: true, actor: req.params.actor });
  });

  app.post('/admin/api/spaces', (req, res) => {
    try {
      const input = z
        .strictObject({
          id: z.string().min(2).max(32),
          prefix: z.string().min(1).max(16).optional(),
          tools: z.array(z.string()).optional(),
          policy: z.record(z.string(), z.unknown()).optional()
        })
        .parse(JSON.parse(res.locals.raw_body.toString('utf8')));
      const created = store.createSpace(input);
      res.status(201).json(created);
    } catch (error) {
      if (error instanceof ToolError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      res.status(400).json({ error: 'Invalid space definition.' });
    }
  });

  app.put('/admin/api/spaces/:space/policy', (req, res) => {
    try {
      const policy = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(res.locals.raw_body.toString('utf8')));
      res.json(store.updateSpacePolicy(req.params.space, policy));
    } catch (error) {
      if (error instanceof ToolError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      res.status(400).json({ error: 'Invalid policy payload.' });
    }
  });

  app.put('/admin/api/config/:key', (req, res) => {
    const key = req.params.key;
    if (key === 'owner_key_sha256') {
      res.status(403).json({ error: 'Cannot overwrite owner key via config.' });
      return;
    }
    try {
      const value = JSON.parse(res.locals.raw_body.toString('utf8'));
      store.setConfig(key, value);
      res.json({ key, saved: true });
    } catch {
      res.status(400).json({ error: 'Invalid JSON value.' });
    }
  });

  app.get('/admin', (_req, res) => {
    prunePending();
    const pendingList = [...pending.values()].filter(
      (p) => p.status === 'pending'
    );
    const spaces = store.listSpaces();
    const identities = store.listIdentities();
    const body = `
      <h1>Dibs Hub</h1>
      <p class="meta">Single-process SQLite WAL engine · ${spaces.length} space(s) · ${identities.length} connected identity(ies)</p>
      <h2>Waiting to connect <span class="pill gray">${pendingList.length}</span></h2>
      <ul class="rows">${
        pendingList.length
          ? pendingList
              .map(
                (p) =>
                  `<li><strong>${html(p.actor)}</strong> — code <code>${html(p.code)}</code> (id: <code>${html(p.id)}</code>)</li>`
              )
              .join('')
          : '<li class="meta">None pending</li>'
      }</ul>
      <h2>Spaces</h2>
      <ul class="rows">${spaces
        .map(
          (s) =>
            `<li><strong>${html(s.id)}</strong> <span class="meta">prefix=${html(s.prefix)} · tools=${s.tools.length}</span></li>`
        )
        .join('')}</ul>
      <h2>Connected identities</h2>
      <ul class="rows">${
        identities.length
          ? identities
              .map(
                (i) =>
                  `<li><strong>${html(i.actor)}</strong> <span class="meta">${i.tools.length} work tools</span></li>`
              )
              .join('')
          : '<li class="meta">None yet — run <code>dibs join &lt;url&gt;</code></li>'
      }</ul>`;
    res.type('html').send(layout({ title: 'Dibs Admin', body }));
  });

  // ---- Native /v0/beads/* and /:space/v0/beads/* API ----
  mountSqliteBeadsApi(app, store, resolveAuth);

  // ---- HTTP Tools + Streamable MCP (for work and any indexed space) ----
  /**
   * @param {Request} req
   * @param {import('express').Response} res
   * @param {string} space
   * @param {string | undefined} toolName
   */
  async function handleToolsOrMcp(req, res, space, toolName) {
    try {
      store.getSpace(space);
    } catch {
      res.status(404).json({ error: `Unknown space: ${space}` });
      return;
    }
    const auth = resolveAuth(req, space);
    if (!auth) {
      res
        .set('WWW-Authenticate', 'Bearer')
        .status(401)
        .json({ error: 'Missing or invalid Dibs bearer token.' });
      return;
    }
    const allowed = auth.tools;
    const gateway = createSqliteGateway(store, space);
    if (toolName === undefined) {
      return serveMcp(req, res, (server) =>
        registerTools(server, gateway, auth.actor, allowed)
      );
    }
    if (req.method !== 'POST') {
      res.sendStatus(405);
      return;
    }
    if (!isTool(toolName) || !allowed.includes(toolName)) {
      res.status(403).json({
        error: isTool(toolName)
          ? `Missing scope '${toolName}' in space '${space}'.`
          : 'Unsupported tool.'
      });
      return;
    }
    try {
      const payload = JSON.parse(res.locals.raw_body.toString('utf8'));
      res.json(await invokeTool(gateway, toolName, auth.actor, payload));
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        res.status(400).json({ error: 'invalid arguments' });
        return;
      }
      if (error instanceof ToolError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      res.status(500).json({ error: 'Internal Dibs error.' });
    }
  }

  app.all(['/tools/:tool', '/mcp'], (req, res) =>
    handleToolsOrMcp(req, res, 'work', req.params.tool)
  );
  app.all(['/:space/tools/:tool', '/:space/mcp'], (req, res) =>
    handleToolsOrMcp(req, res, req.params.space, req.params.tool)
  );

  // ---- In-process lease reclaim timer (zero systemd timers) ----
  const reclaimMs = options.reclaimIntervalMs ?? 30_000;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let reclaimTimer;
  if (reclaimMs > 0) {
    reclaimTimer = setInterval(() => {
      try {
        store.reclaimExpired();
      } catch (error) {
        console.error('reclaim_failed', error);
      }
    }, reclaimMs);
    reclaimTimer.unref?.();
  }

  return {
    app,
    store,
    generatedOwnerKey,
    /**
     * @param {number} [port]
     * @param {string} [host]
     */
    listen(port = 8080, host = '127.0.0.1') {
      const server = createGatewayServer(app);
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve(server);
        });
      });
    },
    close() {
      if (reclaimTimer) clearInterval(reclaimTimer);
      store.close();
    }
  };
}

/**
 * Strip secret fields before returning config in admin overview.
 *
 * @param {Record<string, unknown>} cfg
 */
function redactConfig(cfg) {
  /** @type {Record<string, unknown>} */
  const copy = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (k === 'owner_key_sha256') continue;
    copy[k] = v;
  }
  return copy;
}
