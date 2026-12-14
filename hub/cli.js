import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { authenticate } from './automation.js';
import { bearerToken } from './http.js';
import { loadPolicy, refusal } from './policy.js';

/** @import { Express } from 'express' */

// Match the raw request target before URL normalization. No wildcard proxy.
const key = '[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}';
const routes = Object.entries({
  'GET context': 'context',
  'GET ready': 'ready.list',
  'GET ready:count': 'ready.count',
  'GET stats': 'stats.get',
  'GET issues': 'issues.list',
  'GET issues:query': 'issues.query',
  'GET issues:count': 'issues.count',
  'GET issues/{}': 'issues.get',
  'GET issues/{}/related': 'issues.related',
  'GET dependencies': 'dependencies.list',
  'GET dependencies:count': 'dependencies.count',
  'GET dependencies/blocking': 'dependencies.blocking',
  'GET dependencies/tree': 'dependencies.tree',
  'GET dependencies/cycles': 'dependencies.cycles',
  'GET config': 'config.list',
  'GET config/{}': 'config.get',
  'GET memories': 'memories.list',
  'GET memories/{}': 'memories.get',
  'GET events:watch': 'events.watch',
  'GET events': 'events.list',
  'POST memories': 'memories.remember',
  'POST issues': 'issues.create',
  'PATCH issues/{}': 'issues.update',
  'POST issues/{}/comments': 'issues.addComment',
  'POST issues/{}:claim': 'issues.claim',
  'POST issues/{}:heartbeat': 'issues.heartbeat',
  'POST issues/{}:release': 'issues.release',
  'POST issues/{}:close': 'issues.close',
  'POST issues/{}:reopen': 'issues.reopen',
  'POST issues/{}:casMetadata': 'issues.casMetadata',
  'POST issues:claimNext': 'issues.claimNext',
  'POST issues:batchClose': 'issues.batchClose',
  'POST issues:batchCreate': 'issues.batchCreate',
  'POST issues:batchApply': 'issues.batchApply',
  'POST dependencies:add': 'dependencies.add',
  'POST dependencies:remove': 'dependencies.remove'
}).map(([pattern, operation]) => ({
  pattern: new RegExp('^' + pattern.replace('{}', key) + '$'),
  operation
}));

export const cliTools = routes.map((route) => route.operation);
/**
 * Core 1.4.0 has distinct create, update and batch envelopes. Walk only
 * those envelopes. User metadata and issue text are opaque to core.
 *
 * @param {unknown} value
 * @param {string} actor
 * @param {string} operation
 * @param {string} [releaseHolder] - Authenticated holder for the top-level release only.
 * @param {string} [machine] - The authenticated machine, also accepted as an assignee or sender.
 */
function checkIdentity(
  value,
  actor,
  operation,
  releaseHolder,
  machine = actor
) {
  if (!value || typeof value !== 'object') return;
  for (const [key, field] of Object.entries(value)) {
    // A conditional release can name only the session making the request.
    // Forward the condition so core checks it atomically against the current claim.
    if (releaseHolder && key === 'expected_assignee' && field === releaseHolder)
      continue;
    const name = key.toUpperCase();
    // Native clients populate owner from Git and session from the environment.
    // Replace both with authenticated attribution even in batch envelopes.
    if (name === 'OWNER' || name === 'SESSION') {
      Reflect.set(value, key, actor);
      continue;
    }
    if (
      [
        'FORCE_ASSIGNEE_TRANSFER',
        'EXPECTED_ASSIGNEE',
        'CLOSED_BY_SESSION',
        'ACTOR',
        'AUTHOR',
        'CREATED_BY'
      ].includes(name) ||
      (name === 'FORCE' && operation === 'issues.release') ||
      (['ASSIGNEE', 'SENDER'].includes(name) &&
        field !== actor &&
        field !== machine)
    ) {
      throw new Error('invalid identity');
    }
    if (['ITEMS', 'CREATE', 'UPDATE', 'CLOSE', 'PATCH'].includes(name)) {
      // An envelope is an object or a list of them; check every element.
      for (const item of Array.isArray(field) ? field : [field])
        checkIdentity(item, actor, operation, undefined, machine);
    }
  }
}

// The one write that reads its query: issues:claimNext takes the ready
// listing's filters (core's readyFilters, plus sort). Core refuses any query
// on the other writes, so the gateway forwards none.
const claimNextQuery = new Set([
  'assignee',
  'exclude_label',
  'exclude_type',
  'has_metadata_key',
  'include_deferred',
  'include_ephemeral',
  'label',
  'label_any',
  'label_pattern',
  'label_regex',
  'metadata_field',
  'parent',
  'priority',
  'sort',
  'type',
  'unassigned'
]);

/**
 * The core target for a write: the matched path, plus only the query
 * parameters that write reads, re-encoded from what was checked.
 *
 * @param {string} path
 * @param {string} target - The raw request target.
 * @param {string} operation
 * @returns {{target: string} | {refused: string}}
 */
function writeTarget(path, target, operation) {
  const query = new URLSearchParams(target.slice(path.length + 1));
  const allowed = operation === 'issues.claimNext' ? claimNextQuery : new Set();
  for (const name of query.keys())
    if (!allowed.has(name)) return { refused: name };
  return { target: path + (query.size ? '?' + query : '') };
}

/**
 * Refuse in core's problem format, so the native client prints the detail
 * ("answered 400 invalid_argument: <detail>") instead of a bare status.
 *
 * @param {import('express').Response} res
 * @param {number} status
 * @param {string} code - One of core's problem codes, or permission_denied.
 * @param {string} detail - What went wrong and the fix.
 */
function refuse(res, status, code, detail) {
  return res
    .status(status)
    .type('application/problem+json')
    .send(JSON.stringify({ code, detail, status }));
}

const payload = z.record(z.string(), z.unknown());
const prefix = '/v0/beads/';

/**
 * @param {Express} app
 * @param {string} directory
 * @param {string} project
 * @param {typeof fetch} [send]
 * @param {string} [core] - Core base URL; the contract test runs its own.
 */
export function mountCli(
  app,
  directory,
  project,
  send = fetch,
  core = 'http://127.0.0.1:18131'
) {
  app.use('/v0/beads', async (req, res) => {
    const credential =
      /^([a-f0-9]{64})(?:\.(codex|claude|grok|agy|shell)\.([a-f0-9]{64}))?$/.exec(
        bearerToken(req) ?? ''
      );
    const identity = await authenticate(
      join(directory, 'cli.json'),
      credential?.[1],
      true
    );
    if (!identity)
      return refuse(
        res.set('WWW-Authenticate', 'Bearer'),
        401,
        'unauthenticated',
        'Missing or invalid CLI bearer. Ask the hub owner for a registered credential.'
      );
    const { actor, tools } = identity;
    let target = req.originalUrl;
    const path = target.split('?')[0];
    const operation =
      path.startsWith(prefix) &&
      !target.includes('#') &&
      routes.find((route) =>
        route.pattern.test(req.method + ' ' + path.slice(prefix.length))
      )?.operation;
    if (!operation || !tools.includes(operation))
      return refuse(
        res,
        403,
        'permission_denied',
        operation
          ? 'Ask the hub owner to grant CLI scope ' + operation
          : 'Unsupported CLI route. Delete and sweep are disabled.'
      );
    const stamps = req.headersDistinct['bd-project-id'];
    if (stamps && (stamps.length !== 1 || stamps[0] !== project))
      return refuse(
        res,
        400,
        'invalid_argument',
        'Project mismatch. Check http_target.json expect_project_id against the hub.'
      );
    let body;
    if (req.method !== 'GET') {
      const write = writeTarget(path, target, operation);
      if ('refused' in write)
        return refuse(
          res,
          400,
          'invalid_argument',
          'Unsupported query parameter ' +
            JSON.stringify(write.refused) +
            ' for ' +
            operation +
            '. Send write arguments in the body.'
        );
      target = write.target;
      let policy;
      try {
        policy = await loadPolicy(join(directory, 'policy.json'));
      } catch {
        return refuse(
          res,
          503,
          'internal',
          'The hub write policy is invalid. The hub owner must fix policy.json.'
        );
      }
      try {
        const input = payload.parse(
          JSON.parse(res.locals.raw_body.toString('utf8'))
        );
        // Remove ambiguous spellings instead of relying on the Go decoder's casing.
        for (const field of Object.keys(input)) {
          if (/^(actor|author)$/i.test(field)) delete input[field];
        }
        // A machine can run concurrent agents. When the credential names a
        // session, every write acts as that session, so core's own holder rules
        // (claim, heartbeat, close, release, ...) see one consistent actor and
        // the gateway keeps no list of them. The machine owns the namespace.
        let holder = actor;
        if (credential?.[3]) {
          holder +=
            '/' +
            credential[2] +
            '/' +
            createHash('sha256')
              .update(credential[3])
              .digest('hex')
              .slice(0, 12);
        } else if (operation === 'issues.heartbeat') {
          // Already-running workers can only renew an operator-pinned prior lease.
          const pinned =
            identity.holders?.[
              path.slice('/v0/beads/issues/'.length, -':heartbeat'.length)
            ];
          if (pinned?.startsWith(actor + '/')) holder = pinned;
        }
        checkIdentity(
          input,
          holder,
          operation,
          operation === 'issues.release' ? holder : undefined,
          actor
        );
        const reason = refusal(policy, operation, input, actor);
        if (reason) return refuse(res, 400, 'invalid_argument', reason);
        if (operation === 'issues.addComment') input.author = holder;
        else if (operation !== 'memories.remember') input.actor = holder;
        body = JSON.stringify(input);
      } catch {
        return refuse(
          res,
          400,
          'invalid_argument',
          'Invalid arguments or identity fields. The hub sets actor, owner and session itself.'
        );
      }
    }
    try {
      const token = (
        await readFile(join(directory, 'gateway-token'), 'utf8')
      ).trim();
      if (!token) throw new Error();
      const streaming = operation === 'events.watch';
      const controller = new AbortController();
      res.once('close', () => controller.abort());
      const result = await send(core + target, {
        method: req.method,
        body,
        redirect: 'error',
        signal: streaming
          ? controller.signal
          : AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        headers: {
          ...(streaming && req.headers['last-event-id']
            ? { 'Last-Event-ID': String(req.headers['last-event-id']) }
            : {}),
          Authorization: 'Bearer ' + token,
          'Bd-Project-Id': project,
          'Content-Type': 'application/json'
        }
      });
      console.info(
        'actor=%s operation=%s upstream_status=%s',
        actor,
        operation,
        result.status
      );

      res
        .status(result.status)
        .type(result.headers.get('content-type') ?? 'application/json');
      if (streaming && result.ok && result.body) {
        res.flushHeaders();
        const check = setInterval(async () => {
          const current = await authenticate(
            join(directory, 'cli.json'),
            credential?.[1],
            true
          );
          if (current?.actor !== actor || !current.tools.includes(operation))
            controller.abort();
        }, 15000);
        try {
          await pipeline(
            Readable.fromWeb(
              /** @type {import('node:stream/web').ReadableStream<Uint8Array>} */ (
                result.body
              )
            ),
            res,
            { signal: controller.signal }
          );
        } finally {
          clearInterval(check);
        }
        return;
      }
      const data = await result.text();
      if (operation === 'context' && result.ok) {
        const context = JSON.parse(data);
        /** @param {string} item */
        const granted = (item) =>
          tools.includes(item) && routes.some((r) => r.operation === item);
        context.capabilities = context.capabilities.filter(
          /** @param {string} item */ (item) =>
            item === 'project.enforce' ||
            granted(item) ||
            // Feature tokens such as issues.create.gates extend a granted route.
            routes.some(
              (r) => item.startsWith(r.operation + '.') && granted(r.operation)
            )
        );
        return res.json(context);
      }
      return res.end(data);
    } catch {
      if (res.headersSent || res.destroyed) return res.destroy();
      return refuse(
        res,
        503,
        'db_unavailable',
        'Beads unavailable. Check the issue before retrying a write.'
      );
    }
  });
}
