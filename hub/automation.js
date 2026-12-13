import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { bearerToken, createGatewayApp } from './http.js';
import { serveMcp } from './mcp.js';
import {
  ACTOR,
  ToolError,
  invokeTool,
  isTool,
  registerTools,
  workTools
} from './tools.js';

/** @import { Gateway } from './tools.js' */

const RULE = z.object({
  sha256: z.string().regex(/^[a-f\d]{64}$/),
  tools: z.array(z.string()),
  previous_sha256: z
    .string()
    .regex(/^[a-f\d]{64}$/)
    .optional(),
  grants: z.record(z.string(), z.array(z.string())).optional(),
  holders: z.record(z.string(), z.string()).optional()
});

/**
 * @param {string} file
 * @param {string | undefined} token
 * @param {boolean} [rotation]
 */
export async function authenticate(file, token, rotation = false) {
  if (!token || token.length < 32) {
    return;
  }
  const digest = createHash('sha256').update(token).digest();
  let registry;
  try {
    registry = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(await readFile(file, 'utf8')));
  } catch {
    console.error('gateway_registry_unavailable');
    return;
  }
  for (const [actor, entry] of Object.entries(registry)) {
    const rule = RULE.safeParse(entry);
    if (
      ACTOR.test(actor) &&
      rule.success &&
      (timingSafeEqual(Buffer.from(rule.data.sha256, 'hex'), digest) ||
        (rotation &&
          rule.data.previous_sha256 &&
          timingSafeEqual(
            Buffer.from(rule.data.previous_sha256, 'hex'),
            digest
          )))
    ) {
      if (rotation && !rule.data.tools.length) return;
      return { actor, ...rule.data };
    }
  }
}

/**
 * @param {Gateway} gateway
 * @param {string} file
 * @param {Parameters<typeof createGatewayApp>[0]} [limits]
 */
export function createAutomationApp(gateway, file, limits) {
  const app = createGatewayApp(limits);
  mountTasks(app, file, { name: 'work', gateway, tools: workTools });
  return app;
}
/**
 * @param {import('express').Express} app
 * @param {string} file
 * @param {import('./spaces.js').Space} space
 */
export function mountTasks(app, file, { name: space, gateway, tools }) {
  const base = space === 'work' ? '' : '/' + space;
  app.all([base + '/tools/:tool', base + '/mcp'], async (request, response) => {
    const identity = await spaceIdentity(file, bearerToken(request), space);
    if (!identity) {
      response.set('WWW-Authenticate', 'Bearer').status(401).json({
        error:
          'Missing or invalid automation bearer. Ask the hub owner for a registered credential.'
      });
      return;
    }
    const allowed = tools.filter((tool) => identity.tools.includes(tool));
    if (request.params.tool === undefined)
      return serveMcp(request, response, (server) =>
        registerTools(server, gateway, identity.actor, allowed)
      );
    if (request.method !== 'POST') return response.sendStatus(405);
    const name = request.params.tool;
    if (!isTool(name) || !allowed.includes(name)) {
      response.status(403).json({
        error: isTool(name)
          ? 'Ask the hub owner to grant automation scope ' + name
          : 'Unsupported automation tool.'
      });
      return;
    }
    try {
      const payload = JSON.parse(response.locals.raw_body.toString('utf8'));
      response.json(await invokeTool(gateway, name, identity.actor, payload));
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        response.status(400).json({ error: 'invalid arguments' });
        return;
      }
      if (error instanceof ToolError) {
        response
          .status(
            error.status >= 400 && error.status <= 599 ? error.status : 503
          )
          .json({ error: error.message });
        return;
      }
      response.status(503).json({ error: 'Beads is unavailable' });
    }
  });
}

/**
 * @param {string} file
 * @param {string|undefined} token
 * @param {string} space
 */
export async function spaceIdentity(file, token, space) {
  const existing =
    (space === 'work' || space === 'household') &&
    (await authenticate(file, token));
  if (existing) return existing;
  const identity = await authenticate(join(dirname(file), 'cli.json'), token);
  const tools = identity?.grants?.[space];
  if (identity && tools?.length) return { actor: identity.actor, tools };
}
