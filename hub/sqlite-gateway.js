import { z } from 'zod';
import { ToolError } from './tools.js';

/** @import { Express, Request, Response } from 'express' */
/** @import { DibsStore, IdentityRecord } from './store.js' */
/** @import { CoreRequest, Gateway } from './tools.js' */

/**
 * In-process `Gateway` adapter backed directly by `DibsStore` (SQLite WAL).
 * Zero HTTP loopback hops, zero `bd serve`, zero Dolt.
 *
 * @param {DibsStore} store
 * @param {string} [space]
 * @returns {Gateway}
 */
export function createSqliteGateway(store, space = 'work') {
  return async (_name, actor, request) =>
    dispatchCoreRequest(store, space, actor, request);
}

/**
 * Execute a `/v0/beads/*` CoreRequest directly against `DibsStore`.
 *
 * @param {DibsStore} store
 * @param {string} space
 * @param {string} actor
 * @param {CoreRequest} request
 * @param {{allowReleaseAny?: boolean}} [opts]
 * @returns {unknown}
 */
export function dispatchCoreRequest(store, space, actor, request, opts = {}) {
  const { method, path, params = {}, body } = request;
  const payload =
    body && typeof body === 'object'
      ? /** @type {Record<string, unknown>} */ (body)
      : {};

  if (method === 'GET' && path === '/context') {
    const record = store.getSpace(space);
    return {
      project_id: record.project_id,
      space: record.id,
      prefix: record.prefix,
      version: 'dibs-sqlite-v2',
      capabilities: [
        'project.enforce',
        'policy.external_dependencies',
        'context',
        'ready.list',
        'stats.get',
        'issues.list',
        'issues.get',
        'issues.create',
        'issues.create.gates',
        'issues.update',
        'issues.claim',
        'issues.heartbeat',
        'issues.release',
        'issues.close',
        'issues.close.gates',
        'issues.reopen',
        'issues.claimNext',
        'issues.addComment',
        'dependencies.add',
        'dependencies.remove',
        'memories.list',
        'memories.remember',
        'events.list'
      ]
    };
  }

  if (method === 'GET' && path === '/stats') {
    return store.stats(space);
  }

  if (method === 'GET' && path === '/ready') {
    return store.readyIssues(space, {
      limit: params.limit !== undefined ? Number(params.limit) : undefined,
      label: params.label !== undefined ? String(params.label) : undefined,
      type: params.type !== undefined ? String(params.type) : undefined,
      exclude_type:
        params.exclude_type !== undefined
          ? String(params.exclude_type)
          : undefined,
      priority:
        params.priority !== undefined ? Number(params.priority) : undefined
    });
  }

  if (method === 'GET' && path === '/issues') {
    return store.listIssues(space, {
      status: params.status !== undefined ? String(params.status) : undefined,
      type: params.type !== undefined ? String(params.type) : undefined,
      exclude_type:
        params.exclude_type !== undefined
          ? String(params.exclude_type)
          : undefined,
      assignee:
        params.assignee !== undefined ? String(params.assignee) : undefined,
      label: params.label !== undefined ? String(params.label) : undefined,
      updated_after:
        params.updated_after !== undefined
          ? String(params.updated_after)
          : undefined,
      ids:
        params.ids !== undefined
          ? String(params.ids)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined,
      q: params.q !== undefined ? String(params.q) : undefined,
      limit: params.limit !== undefined ? Number(params.limit) : undefined
    });
  }

  if (method === 'POST' && path === '/issues') {
    return store.createIssue(space, payload, actor);
  }

  if (method === 'POST' && path === '/issues:claimNext') {
    const claimed = store.claimNext(space, actor, {
      label: params.label !== undefined ? String(params.label) : undefined,
      type: params.type !== undefined ? String(params.type) : undefined,
      exclude_type:
        params.exclude_type !== undefined
          ? String(params.exclude_type)
          : undefined,
      priority:
        params.priority !== undefined ? Number(params.priority) : undefined
    });
    if (!claimed) throw new ToolError('No ready issues to claim.', 404);
    return claimed;
  }

  const issueMatch = /^\/issues\/([^/:]+)(?::([a-zA-Z]+)|\/(comments))?$/.exec(
    path
  );
  if (issueMatch) {
    const id = decodeURIComponent(issueMatch[1]);
    const action = issueMatch[2];
    const sub = issueMatch[3];

    if (method === 'GET' && !action && !sub) {
      return store.getIssue(space, id, {
        includeComments: params.include_comments === 'true',
        includeDependencies: params.include_dependencies !== 'false',
        includeDependents: params.include_dependents === 'true'
      });
    }
    if (method === 'PATCH' && !action && !sub) {
      const patch =
        payload.patch && typeof payload.patch === 'object'
          ? /** @type {Record<string, unknown>} */ (payload.patch)
          : payload;
      return store.updateIssue(space, id, patch, actor, {
        expected_version:
          payload.expected_version !== undefined
            ? String(payload.expected_version)
            : undefined
      });
    }
    if (method === 'POST' && action === 'claim') {
      return store.claimIssue(space, id, actor);
    }
    if (method === 'POST' && action === 'heartbeat') {
      return store.heartbeatIssue(space, id, actor);
    }
    if (method === 'POST' && action === 'release') {
      return store.releaseIssue(space, id, actor, {
        expected_assignee:
          typeof payload.expected_assignee === 'string'
            ? payload.expected_assignee
            : undefined,
        allowAny: opts.allowReleaseAny,
        reason: typeof payload.reason === 'string' ? payload.reason : undefined
      });
    }
    if (method === 'POST' && action === 'close') {
      return store.closeIssue(space, id, actor, {
        reason: typeof payload.reason === 'string' ? payload.reason : '',
        force: payload.force === true,
        expected_version:
          payload.expected_version !== undefined
            ? String(payload.expected_version)
            : undefined
      });
    }
    if (method === 'POST' && action === 'reopen') {
      return store.reopenIssue(space, id, actor);
    }
    if (method === 'POST' && sub === 'comments') {
      const text = z.string().min(1).max(16000).parse(payload.text);
      return store.addComment(space, id, actor, text);
    }
  }

  if (method === 'POST' && path === '/dependencies:add') {
    const edges = Array.isArray(payload.edges)
      ? payload.edges
      : [
          {
            issue_id: payload.issue_id,
            depends_on_id: payload.depends_on_id,
            type: payload.type ?? 'blocks'
          }
        ];
    const added = [];
    for (const raw of edges) {
      if (!raw || typeof raw !== 'object') continue;
      const edge = /** @type {Record<string, unknown>} */ (raw);
      added.push(
        store.addDependency(
          space,
          String(edge.issue_id),
          String(edge.depends_on_id),
          String(edge.type ?? 'blocks')
        )
      );
    }
    return { added };
  }

  if (method === 'POST' && path === '/dependencies:remove') {
    return store.removeDependency(
      space,
      String(payload.issue_id),
      String(payload.depends_on_id),
      typeof payload.type === 'string' ? payload.type : undefined
    );
  }

  if (method === 'GET' && path === '/memories') {
    return { items: store.listMemories(space) };
  }

  if (method === 'POST' && path === '/memories') {
    const key = z.string().min(1).max(128).parse(payload.key);
    const content = z
      .string()
      .min(1)
      .max(16000)
      .parse(payload.content ?? payload.value);
    return store.rememberMemory(space, key, content, actor);
  }

  if (method === 'GET' && path === '/events') {
    return {
      items: store.listEvents(
        space,
        params.since !== undefined ? Number(params.since) : 0,
        params.limit !== undefined ? Number(params.limit) : 100
      )
    };
  }

  throw new ToolError(`Unsupported route: ${method} ${path}`, 404);
}

/**
 * Mount the `/v0/beads/*` and `/:space/v0/beads/*` HTTP API backed directly by
 * `DibsStore`, enforcing bearer authentication and space tool grants.
 *
 * @param {Express} app
 * @param {DibsStore} store
 * @param {(req: Request, space: string) => {actor: string, identity: IdentityRecord, tools: string[]} | undefined} resolveAuth
 */
export function mountSqliteBeadsApi(app, store, resolveAuth) {
  /**
   * @param {Request} req
   * @param {Response} res
   * @param {string} space
   * @param {string} subPath
   */
  function handle(req, res, space, subPath) {
    const auth = resolveAuth(req, space);
    if (!auth) {
      res.set('WWW-Authenticate', 'Bearer').status(401).json({
        code: 'unauthenticated',
        detail: 'Missing or invalid Dibs bearer token.',
        status: 401
      });
      return;
    }

    // Read-only routes need at least one read tool; writes require matching tool.
    const requiredTool = toolForRoute(req.method, subPath);
    if (!requiredTool || !auth.tools.includes(requiredTool)) {
      res.status(403).json({
        code: 'permission_denied',
        detail: requiredTool
          ? `Scope '${requiredTool}' is required in space '${space}'.`
          : 'Unsupported route.',
        status: 403
      });
      return;
    }

    /** @type {Record<string, string | number | undefined>} */
    const params = {};
    for (const [k, v] of Object.entries(req.query)) {
      if (typeof v === 'string') params[k] = v;
    }

    let body;
    if (req.method !== 'GET' && res.locals.raw_body?.length) {
      try {
        body = JSON.parse(res.locals.raw_body.toString('utf8'));
      } catch {
        res.status(400).json({
          code: 'invalid_argument',
          detail: 'Request body must be valid JSON.',
          status: 400
        });
        return;
      }
    }

    // A client that names another project is pointed at the wrong hub space.
    const stamps = req.headersDistinct['bd-project-id'];
    if (
      stamps &&
      (stamps.length !== 1 || stamps[0] !== store.getSpace(space).project_id)
    ) {
      res.status(400).json({
        code: 'invalid_argument',
        detail:
          'Project mismatch. Check http_target.json expect_project_id against the hub.',
        status: 400
      });
      return;
    }

    try {
      const result = dispatchCoreRequest(
        store,
        space,
        auth.actor,
        { method: req.method, path: subPath, params, body },
        { allowReleaseAny: auth.tools.includes('release_any') }
      );
      res.json(result);
    } catch (error) {
      if (error instanceof ToolError) {
        res.status(error.status).json({
          code: error.status === 409 ? 'conflict' : 'invalid_argument',
          detail: error.message,
          status: error.status
        });
        return;
      }
      if (error instanceof z.ZodError) {
        res.status(400).json({
          code: 'invalid_argument',
          detail: 'Invalid request arguments.',
          status: 400
        });
        return;
      }
      res.status(500).json({
        code: 'internal',
        detail: 'Internal Dibs store error.',
        status: 500
      });
    }
  }

  app.use('/v0/beads', (req, res) => handle(req, res, 'work', req.path));
  app.use('/:space/v0/beads', (req, res) =>
    handle(req, res, req.params.space, req.path)
  );
}

/**
 * Map a `/v0/beads` route to the coarse Dibs tool name that authorizes it.
 *
 * @param {string} method
 * @param {string} path
 */
function toolForRoute(method, path) {
  if (method === 'GET') {
    if (path === '/ready') return 'ready';
    if (path === '/context' || path === '/stats' || path === '/issues')
      return 'list';
    if (path === '/memories' || path === '/events') return 'list';
    if (/^\/issues\/[^/:]+$/.test(path)) return 'show';
    return undefined;
  }
  if (method === 'POST' && path === '/issues') return 'create';
  if (method === 'PATCH' && /^\/issues\/[^/:]+$/.test(path)) return 'update';
  if (method === 'POST' && path === '/issues:claimNext') return 'claim';
  if (
    method === 'POST' &&
    /^\/issues\/[^/:]+:(?:claim|heartbeat|release)$/.test(path)
  )
    return 'claim';
  if (method === 'POST' && /^\/issues\/[^/:]+:(?:close|reopen)$/.test(path))
    return 'close';
  if (method === 'POST' && /^\/issues\/[^/:]+\/comments$/.test(path))
    return 'comment';
  if (method === 'POST' && path === '/dependencies:add') return 'dep_add';
  if (method === 'POST' && path === '/dependencies:remove') return 'dep_remove';
  if (method === 'POST' && path === '/memories') return 'create';
  return undefined;
}
