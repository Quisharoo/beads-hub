import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { loadPolicy, refusal } from './policy.js';

/** @import { CallToolResult } from '@modelcontextprotocol/sdk/types.js' */
/** @import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js' */

export const ACTOR = /^[a-z\d][a-z\d_.-]{0,79}$/i;
const ID = z.string().regex(/^[a-z\d][a-z\d_.-]{0,254}$/i);
const LIMIT = z.number().int().min(1).max(100).default(25);
const TITLE = z.string().min(1).max(255);
const DESCRIPTION = z.string().max(16000);
const PRIORITY = z.number().int().min(0).max(4);
// A label such as app, repo:onemore or personal. policy.json may require one
// project label on every create, so every create interface must carry labels.
const LABEL = z.string().regex(/^[a-z\d][\w:.-]{0,63}$/i);
const STATUS = z.enum(['open', 'in_progress', 'blocked', 'closed']);
const ISSUE_TYPE = z.enum(['task', 'bug', 'feature', 'epic', 'chore']);

/** @typedef {{method: string, path: string, params?: Record<string, string | number | undefined>, body?: object}} CoreRequest */
/** @typedef {(name: string, actor: string, request: CoreRequest) => Promise<unknown>} Gateway */

export class ToolError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   */
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {string} tokenFile
 * @param {string} project_id
 * @param {number} port
 * @param {string} [policyFile] - Operator write policy; omit for a space without one.
 * @returns {Gateway}
 */
export function createGateway(tokenFile, project_id, port, policyFile) {
  const base = 'http://127.0.0.1:' + port;
  if (!project_id) {
    throw new Error('Beads project ID is required');
  }
  return async (name, actor, { method, path, params, body }) => {
    if (policyFile && method === 'POST' && path === '/issues') {
      const policy = await loadPolicy(policyFile).catch(() => {
        throw new ToolError(
          'The hub write policy is invalid. The hub owner must fix policy.json.',
          503
        );
      });
      const reason = refusal(policy, 'issues.create', body, actor);
      if (reason) throw new ToolError(reason, 400);
    }
    const url = new URL(base + '/v0/beads' + path);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined) {
        url.searchParams.set(key, String(value));
      }
    }
    let result;
    try {
      const token = (await readFile(tokenFile, 'utf8')).trim();
      if (!token) {
        throw new Error('Empty gateway token');
      }
      result = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Bd-Project-Id': project_id,
          'Content-Type': 'application/json'
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      throw new ToolError(
        'Beads is unavailable. Check the issue before retrying a write.',
        503
      );
    }
    console.info(
      'actor=%s operation=%s upstream_status=%s',
      actor,
      name,
      result.status
    );
    if (!result.ok) {
      throw new ToolError(
        `Beads returned HTTP ${result.status}`,
        result.status
      );
    }
    try {
      return await result.json();
    } catch {
      throw new ToolError('Beads returned an invalid response.', 502);
    }
  };
}

/**
 * @template {z.ZodRawShape} Shape
 * @param {string} description
 * @param {Shape} shape
 * @param {(input: z.output<z.ZodObject<Shape>>, actor: string) => CoreRequest} buildRequest
 */
function tool(description, shape, buildRequest) {
  const schema = z.strictObject(shape);
  return {
    description,
    schema,
    /**
     * @param {Gateway} gateway
     * @param {string} name
     * @param {string} actor
     * @param {unknown} input
     */
    execute(gateway, name, actor, input) {
      return gateway(name, actor, buildRequest(schema.parse(input), actor));
    }
  };
}

const TOOLS = Object.freeze({
  list: tool(
    'List issues with an optional status filter.',
    { status: STATUS.optional(), limit: LIMIT },
    ({ status, limit }) => ({
      method: 'GET',
      path: '/issues',
      params: status === undefined ? { limit } : { status, limit }
    })
  ),
  show: tool(
    'Read an issue, its revision, and its comments.',
    { id: ID },
    ({ id }) => ({
      method: 'GET',
      path: `/issues/${id}`,
      params: { include_comments: 'true' }
    })
  ),
  ready: tool(
    'List unblocked issues ready for work.',
    { limit: LIMIT },
    ({ limit }) => ({
      method: 'GET',
      path: '/ready',
      params: { limit }
    })
  ),
  create: tool(
    'Create a Beads issue. Give labels an area and exactly one project, such as ["app", "repo:onemore"], or ["personal"] for the owner\'s own tasks.',
    {
      title: TITLE,
      description: DESCRIPTION.default(''),
      acceptance_criteria: DESCRIPTION.optional(),
      issue_type: ISSUE_TYPE.default('task'),
      priority: PRIORITY.default(2),
      labels: z.array(LABEL).max(20).optional()
    },
    (input, actor) => ({
      method: 'POST',
      path: '/issues',
      body: { ...input, actor, owner: actor }
    })
  ),
  update: tool(
    'Update an issue using the revision returned by show.',
    {
      id: ID,
      expected_version: z.string().min(1),
      title: TITLE.optional(),
      description: DESCRIPTION.optional(),
      priority: PRIORITY.optional()
    },
    ({ id, expected_version, ...patch }, actor) => {
      if (Object.values(patch).every((value) => value === undefined)) {
        throw new ToolError('Provide at least one changed field.', 400);
      }
      return {
        method: 'PATCH',
        path: `/issues/${id}`,
        body: { actor, patch, expected_version }
      };
    }
  ),
  claim: tool(
    'Claim an issue for the authenticated actor.',
    { id: ID },
    ({ id }, actor) => ({
      method: 'POST',
      path: `/issues/${id}:claim`,
      body: { actor }
    })
  ),
  close: tool(
    'Close an issue with an optional reason.',
    { id: ID, reason: DESCRIPTION.default('') },
    ({ id, reason }, actor) => ({
      method: 'POST',
      path: `/issues/${id}:close`,
      body: { actor, reason }
    })
  ),
  comment: tool(
    'Add a comment as the authenticated actor.',
    { id: ID, text: DESCRIPTION },
    ({ id, text }, actor) => ({
      method: 'POST',
      path: `/issues/${id}/comments`,
      body: { author: actor, text }
    })
  ),
  dep_add: tool(
    'Add a blocking dependency.',
    { id: ID, depends_on: ID },
    ({ id, depends_on }, actor) => ({
      method: 'POST',
      path: '/dependencies:add',
      body: {
        actor,
        edges: [{ issue_id: id, depends_on_id: depends_on, type: 'blocks' }]
      }
    })
  ),
  dep_remove: tool(
    'Remove a dependency.',
    { id: ID, depends_on: ID },
    ({ id, depends_on }, actor) => ({
      method: 'POST',
      path: '/dependencies:remove',
      body: { actor, issue_id: id, depends_on_id: depends_on }
    })
  )
});

/**
 * @param {string} name
 * @returns {name is keyof typeof TOOLS}
 */
export function isTool(name) {
  return Object.hasOwn(TOOLS, name);
}

/**
 * @param {Gateway} gateway
 * @param {keyof typeof TOOLS} name
 * @param {string} actor
 * @param {unknown} input
 */
export function invokeTool(gateway, name, actor, input) {
  return TOOLS[name].execute(gateway, name, actor, input);
}

/**
 * @param {McpServer} server
 * @param {Gateway} gateway
 * @param {string} actor
 * @param {string[]} [allowed]
 */
export function registerTools(server, gateway, actor, allowed = workTools) {
  for (const [name, tool] of Object.entries(TOOLS)) {
    if (!allowed.includes(name)) continue;
    /**
     * @param {unknown} input
     * @returns {Promise<CallToolResult>}
     */
    async function handle(input) {
      try {
        const result = await tool.execute(gateway, name, actor, input);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const text =
          error instanceof ToolError
            ? error.message
            : 'Invalid tool arguments or Beads response.';
        return { isError: true, content: [{ type: 'text', text }] };
      }
    }
    server.registerTool(
      name,
      { description: tool.description, inputSchema: tool.schema },
      handle
    );
  }
}

export const workTools = Object.keys(TOOLS);
