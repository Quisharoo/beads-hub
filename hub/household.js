import { z } from 'zod';
import { spaceIdentity } from './automation.js';
import { bearerToken } from './http.js';
import { serveMcp } from './mcp.js';

/** @import {Gateway} from './tools.js' */

const id = z.string().regex(/^home-[a-z0-9]+$/);
const title = z.string().trim().min(1).max(255);
const item = z.object({
  id,
  title,
  status: z.enum(['open', 'closed']),
  description: z.string().optional(),
  labels: z.array(z.string()).optional()
});
const cursor = z.string().max(4096).optional();
const tools = /** @type {const} */ ({
  add: [
    'Add a to-do or an item to buy.',
    z.strictObject({ title, shopping: z.boolean().default(false) })
  ],
  list: [
    'List open household tasks, meals and shopping.',
    z.strictObject({ cursor })
  ],
  done: [
    'Mark a household item done using its exact ID.',
    z.strictObject({ id })
  ],
  plan_meal: [
    'Plan one meal with a date and optional ingredients.',
    z.strictObject({
      date: z.iso.date(),
      title,
      ingredients: z
        .array(title.regex(/^[^\r\n]+$/))
        .max(40)
        .default([])
    })
  ],
  shopping_list: [
    'Show items to buy and ingredients for planned meals. Combine quantities when useful.',
    z.strictObject({ cursor })
  ]
});

/** @typedef {keyof typeof tools} Name */
export const householdTools = /** @type {Name[]} */ (Object.keys(tools));
/**
 * @param {Gateway} gateway
 * @param {string} actor
 * @param {Name} name
 * @param {unknown} input
 */
async function invoke(gateway, actor, name, input) {
  const args = tools[name][1].parse(input);
  if (!('title' in args) && !('id' in args)) {
    const page = z.object({ items: z.array(item), next_cursor: cursor }).parse(
      await gateway(name, actor, {
        method: 'GET',
        path: '/issues',
        params: { status: 'open', limit: 100, cursor: args.cursor }
      })
    );
    if (name === 'shopping_list')
      return {
        ...page,
        items: page.items.flatMap(
          /** @returns {{title:string,id?:string,meal_id?:string}[]} */
          (i) =>
            i.labels?.includes('meal')
              ? (i.description ?? '')
                  .split('\n')
                  .slice(1)
                  .map((title) => ({ title, meal_id: i.id }))
              : i.labels?.includes('shopping')
                ? [{ title: i.title, id: i.id }]
                : []
        )
      };
    return page;
  } else if ('id' in args) {
    return z.object({ issue: item }).parse(
      await gateway(name, actor, {
        method: 'POST',
        path: '/issues/' + args.id + ':close',
        body: { actor, reason: 'Done' }
      })
    ).issue;
  } else {
    const meal = 'date' in args;
    return item.parse(
      await gateway(name, actor, {
        method: 'POST',
        path: '/issues',
        body: {
          actor,
          title: args.title,
          issue_type: 'task',
          priority: 2,
          labels: [meal ? 'meal' : args.shopping ? 'shopping' : 'todo'],
          description: meal ? [args.date, ...args.ingredients].join('\n') : ''
        }
      })
    );
  }
}

const failure =
  'Could not confirm the household item. Check the list before trying again.';
/**
 * @param {import('express').Express} app
 * @param {Gateway} gateway
 * @param {string} file
 */
export function mountHousehold(app, gateway, file) {
  app.all(['/household/tools/:tool', '/household/mcp'], async (req, res) => {
    const identity = await spaceIdentity(file, bearerToken(req), 'household');
    if (!identity) return res.set('WWW-Authenticate', 'Bearer').sendStatus(401);
    const { actor } = identity;
    const allowed = Object.keys(tools).filter(
      /** @returns {name is Name} */ (name) => identity.tools.includes(name)
    );
    if (req.params.tool !== undefined) {
      if (req.method !== 'POST')
        return res.set('Allow', 'POST').sendStatus(405);
      const name = allowed.find((n) => n === req.params.tool);
      if (!name) return res.sendStatus(403);
      try {
        const input = JSON.parse(res.locals.raw_body.toString('utf8'));
        if (!tools[name][1].safeParse(input).success)
          return res.sendStatus(400);
        res.json(await invoke(gateway, actor, name, input));
      } catch (error) {
        if (error instanceof SyntaxError) return res.sendStatus(400);
        res.status(503).json({ error: failure });
      }
      return;
    }
    await serveMcp(req, res, (server) =>
      registerHousehold(server, gateway, actor, allowed)
    );
  });
}

/**
 * @param {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer} server
 * @param {Gateway} gateway
 * @param {string} actor
 * @param {string[]} [allowed]
 */
export function registerHousehold(
  server,
  gateway,
  actor,
  allowed = householdTools
) {
  for (const name of householdTools) {
    if (!allowed.includes(name)) continue;
    const [description, inputSchema] = tools[name];
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        annotations: {
          readOnlyHint: name === 'list' || name === 'shopping_list',
          destructiveHint: false,
          openWorldHint: false
        }
      },
      /**
       * @param {unknown} input
       * @returns {Promise<import('@modelcontextprotocol/sdk/types.js').CallToolResult>}
       */
      async (input) => {
        try {
          const result = await invoke(gateway, actor, name, input);
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }]
          };
        } catch {
          return {
            isError: true,
            content: [{ type: 'text', text: failure }]
          };
        }
      }
    );
  }
}
