import { createHash } from 'node:crypto';
import { z } from 'zod';
import { spaceIdentity } from './automation.js';
import { bearerToken } from './http.js';
import { serveMcp } from './mcp.js';
import { ToolError } from './tools.js';

/** @import {Gateway, CoreRequest} from './tools.js' */

const id = z.string().regex(/^home-[a-z0-9]+$/);
const title = z.string().trim().min(1).max(255);
const status = z.enum(['open', 'closed']);
const item = z.object({
  id,
  title,
  status,
  description: z.string().optional(),
  labels: z.array(z.string()).optional()
});
const cursor = z.string().max(4096).optional();
const page = z.object({ items: z.array(item), next_cursor: cursor });
const keyConflict = 'Idempotency key already used for different input.';
const idempotency_key = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .optional()
  .describe(
    'Use a fresh key per request. Reuse it only for identical retries.'
  );
const tools = /** @type {const} */ ({
  add: [
    'Add one to-do or shopping item with title, or several with items (one title per entry). Set shopping=true for groceries.',
    z
      .strictObject({
        title: title.optional(),
        items: z.array(title).min(1).max(40).optional(),
        shopping: z.boolean().default(false),
        idempotency_key
      })
      .refine((a) => !!a.title !== !!a.items, 'Supply either title or items.'),
    z.object({ items: z.array(item) })
  ],
  list: [
    'List household items. Defaults to open. Search matches part of a title or description.',
    z.strictObject({
      cursor,
      kind: z.enum(['todo', 'shopping', 'meal']).optional(),
      status: status.default('open'),
      search: title.optional()
    }),
    page
  ],
  done: [
    'Mark done or remove by closing, never deleting. Pass an exact ID or an exact open title (case insensitive) without listing first. Ask which candidate if ambiguous.',
    z
      .strictObject({ id: id.optional(), title: title.optional() })
      .refine((a) => !!a.id !== !!a.title, 'Supply either id or title.'),
    z.object({ item: item.optional(), candidates: z.array(item).optional() })
  ],
  plan_meal: [
    'Plan one meal with a date and optional ingredients.',
    z.strictObject({
      date: z.iso.date(),
      title,
      ingredients: z
        .array(title.regex(/^[^\r\n]+$/))
        .max(40)
        .default([]),
      idempotency_key
    }),
    item
  ],
  shopping_list: [
    'Show items to buy and ingredients for planned meals. Combine quantities when useful.',
    z.strictObject({ cursor }),
    z.object({
      items: z.array(
        z.object({ title, id: id.optional(), meal_id: id.optional() })
      ),
      next_cursor: cursor
    })
  ],
  edit: ['Rename an item by exact ID.', z.strictObject({ id, title }), item],
  reopen: [
    'Undo done by reopening a closed item by exact ID.',
    z.strictObject({ id }),
    item
  ]
});

/** @typedef {keyof typeof tools} Name */
/** @typedef {(request:CoreRequest)=>Promise<unknown>} Call */
export const householdTools = /** @type {Name[]} */ (Object.keys(tools));

/** @param {unknown} value */
function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * @param {Call} call
 * @param {string} actor
 * @param {z.output<typeof tools.add[1]> | z.output<typeof tools.plan_meal[1]>} args
 */
async function create(call, actor, args) {
  const meal = 'date' in args;
  const titles = meal
    ? [args.title]
    : (args.items ?? [title.parse(args.title)]);
  const rows = titles.map((title) => ({
    title,
    issue_type: 'task',
    priority: 2,
    labels: [meal ? 'meal' : args.shopping ? 'shopping' : 'todo'],
    description: meal ? [args.date, ...args.ingredients].join('\n') : ''
  }));
  const key = args.idempotency_key;
  if (!key) {
    if (rows.length === 1)
      return [
        item.parse(
          await call({
            method: 'POST',
            path: '/issues',
            body: { actor, ...rows[0] }
          })
        )
      ];
    return page.parse(
      await call({
        method: 'POST',
        path: '/issues:batchCreate',
        body: { actor, items: rows }
      })
    ).items;
  }
  // Atomic create-only IDs make the first row a durable receipt for the entire batch.
  const request_hash = digest(rows);
  const items = rows.map((row, index) => ({
    kind: 'create',
    create: {
      ...row,
      id: 'home-' + digest([actor, key, index]).slice(0, 32),
      metadata: { request_hash }
    }
  }));
  try {
    const receipt = z
      .object({
        items: z
          .array(z.object({ issue_id: id, changed: z.literal(true) }))
          .length(items.length)
      })
      .parse(
        await call({
          method: 'POST',
          path: '/issues:batchApply',
          body: { actor, items }
        })
      );
    if (
      receipt.items.some(
        (entry, index) => entry.issue_id !== items[index].create.id
      )
    )
      throw new ToolError('Invalid receipt', 502);
  } catch (error) {
    if (!(error instanceof ToolError && error.status === 409)) throw error;
    const previous = await call({
      method: 'GET',
      path: '/issues/' + items[0].create.id
    });
    if (
      z
        .object({
          metadata: z.object({ request_hash: z.literal(request_hash) })
        })
        .safeParse(previous).success === false
    )
      throw new ToolError(keyConflict, 409);
  }
  // Replay the original receipt even if the item has since been renamed or closed.
  return items.map(({ create }) => item.parse({ ...create, status: 'open' }));
}

/**
 * @param {Call} call
 * @param {string} [cursor]
 * @param {string} [status]
 */
async function readPage(call, cursor, status = 'open') {
  return page.parse(
    await call({
      method: 'GET',
      path: '/issues',
      params: { status, limit: 100, cursor }
    })
  );
}

/**
 * @param {Call} call
 * @param {string} title
 */
async function matches(call, title) {
  const candidates = [];
  const seen = new Set();
  let cursor;
  do {
    const result = await readPage(call, cursor);
    candidates.push(
      ...result.items.filter(
        (i) => i.title.toLowerCase() === title.toLowerCase()
      )
    );
    cursor = result.next_cursor;
    if (seen.has(cursor)) throw new ToolError('Repeated cursor', 502);
    seen.add(cursor);
  } while (cursor);
  if (!candidates.length)
    throw new ToolError('No matching open household item.', 404);
  return candidates;
}

/**
 * @param {Gateway} gateway
 * @param {string} actor
 * @param {Name} name
 * @param {unknown} input
 */
async function invoke(gateway, actor, name, input) {
  /** @type {Call} */
  const call = (req) => gateway(name, actor, req);
  if (name === 'add' || name === 'plan_meal') {
    const args = tools[name][1].parse(input);
    const items = await create(call, actor, args);
    return 'date' in args ? items[0] : { items };
  }
  if (name === 'done' || name === 'edit' || name === 'reopen') {
    const args = tools[name][1].parse(input);
    const requested = 'title' in args ? args.title : undefined;
    let target = args.id;
    let expected_version;
    if (!target) {
      const candidates = await matches(call, title.parse(requested));
      if (candidates.length > 1) return { candidates };
      target = candidates[0].id;
    }
    const path = '/issues/' + target;
    if (name === 'edit' || !args.id) {
      const current = item
        .extend({ revision: z.string().min(1) })
        .parse(await call({ method: 'GET', path }));
      if (
        !args.id &&
        (current.status !== 'open' ||
          current.title.toLowerCase() !== requested?.toLowerCase())
      )
        throw new ToolError('Item changed.', 409);
      expected_version = current.revision;
    }
    const reopen = name === 'reopen';
    const result = await call(
      name === 'edit'
        ? {
            method: 'PATCH',
            path,
            body: { actor, patch: { title: requested }, expected_version }
          }
        : {
            method: 'POST',
            path: path + (reopen ? ':reopen' : ':close'),
            body: {
              actor,
              reason: reopen ? 'Reopened' : 'Done',
              expected_version
            }
          }
    );
    const changed = z.object({ issue: item }).parse(result).issue;
    return name === 'done' ? { item: changed } : changed;
  }
  if (name === 'list') {
    const args = tools.list[1].parse(input);
    const result = await readPage(call, args.cursor, args.status);
    const search = args.search?.toLowerCase();
    return {
      ...result,
      items: result.items.filter(
        (i) =>
          (!args.kind || i.labels?.includes(args.kind)) &&
          (!search ||
            [i.title, i.description].some((s) =>
              s?.toLowerCase().includes(search)
            ))
      )
    };
  }
  const result = await readPage(
    call,
    tools.shopping_list[1].parse(input).cursor
  );
  return {
    ...result,
    items: result.items.flatMap(
      /** @returns {{title:string,id?:string,meal_id?:string}[]} */
      (i) =>
        i.labels?.includes('meal')
          ? (i.description ?? '')
              .split('\n')
              .slice(1)
              .filter(Boolean)
              .map((title) => ({ title, meal_id: i.id }))
          : i.labels?.includes('shopping')
            ? [{ title: i.title, id: i.id }]
            : []
    )
  };
}

/** @param {unknown} error */
function failure(error) {
  const status = error instanceof ToolError ? error.status : 503;
  if (status === 404) return new ToolError('Household item not found.', 404);
  if (status === 400 || status === 422)
    return new ToolError(
      'Invalid household input. Check the tool arguments.',
      400
    );
  if (status === 409 || status === 412)
    return new ToolError(
      error instanceof ToolError && error.message === keyConflict
        ? error.message
        : 'Household item changed. Check it before retrying.',
      409
    );
  return new ToolError(
    'Household service unavailable. Try later. For uncertain adds or meals, reuse the same key or check the list first.',
    503
  );
}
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
          throw new ToolError('Invalid input', 400);
        const result = await invoke(gateway, actor, name, input);
        // Keep the original single-item HTTP response for existing clients.
        if ('item' in result) res.json(result.item);
        else if (name === 'add' && input.title && 'items' in result)
          res.json(result.items[0]);
        else res.json(result);
      } catch (error) {
        const problem = failure(
          error instanceof SyntaxError
            ? new ToolError('Invalid JSON', 400)
            : error
        );
        res.status(problem.status).json({ error: problem.message });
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
    const [description, inputSchema, outputSchema] = tools[name];
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        outputSchema,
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
            structuredContent: result,
            content: [
              {
                type: 'text',
                text:
                  'candidates' in result
                    ? 'Several items match. Ask which one to close.'
                    : 'items' in result
                      ? result.items.length + ' items returned.'
                      : 'Household item confirmed.'
              }
            ]
          };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: 'text', text: failure(error).message }]
          };
        }
      }
    );
  }
}
