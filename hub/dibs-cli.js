#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createStandaloneHub } from './standalone.js';
import { hashToken } from './store.js';

/**
 * @typedef {Object} ClientConfig
 * @property {string} url
 * @property {string} actor
 * @property {string} token
 * @property {string} [project_id]
 */

/** @param {string[]} argv */
export function parseArgs(argv) {
  /** @type {string[]} */
  const positional = [];
  /** @type {Record<string, string | boolean | string[]>} */
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('-') || arg === '-') {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = (eq >= 0 ? arg.slice(0, eq) : arg).replace(/^-+/, '');
    const next = eq >= 0 ? arg.slice(eq + 1) : argv[i + 1];
    const isFlagOnly = eq < 0 && (next === undefined || next.startsWith('-'));
    const value = isFlagOnly ? true : String(next);
    if (!isFlagOnly && eq < 0) i += 1;
    if (key in flags) {
      const existing = flags[key];
      flags[key] = Array.isArray(existing)
        ? [...existing, String(value)]
        : [String(existing), String(value)];
    } else {
      flags[key] = value;
    }
  }
  return { positional, flags };
}

/** @param {string} [configPath] */
export function defaultClientConfigPath(configPath) {
  return (
    configPath ??
    process.env.DIBS_CONFIG ??
    join(homedir(), '.config', 'dibs', 'client.json')
  );
}

/**
 * @param {string} configPath
 * @returns {ClientConfig}
 */
export function loadClientConfig(configPath) {
  if (!existsSync(configPath)) {
    throw new Error(
      `Not connected to a Dibs hub (${configPath} missing). Run: dibs join <hub-url>`
    );
  }
  return JSON.parse(readFileSync(configPath, 'utf8'));
}

/**
 * Save machine credentials with mode 0600.
 *
 * @param {string} configPath
 * @param {ClientConfig} config
 */
export function saveClientConfig(configPath, config) {
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', {
    mode: 0o600
  });
}

/**
 * Register the Dibs Streamable HTTP MCP endpoint in Claude Code / Cursor
 * user config if requested (`--setup-mcp`), preserving unrelated entries.
 *
 * @param {string} targetFile
 * @param {ClientConfig} config
 */
export function registerMcpConfig(targetFile, config) {
  /** @type {Record<string, unknown>} */
  let doc = {};
  if (existsSync(targetFile)) {
    doc = JSON.parse(readFileSync(targetFile, 'utf8'));
  }
  const existing =
    doc.mcpServers && typeof doc.mcpServers === 'object'
      ? /** @type {Record<string, unknown>} */ (doc.mcpServers)
      : {};
  doc.mcpServers = {
    ...existing,
    dibs: {
      type: 'http',
      url: `${config.url.replace(/\/$/, '')}/mcp`,
      headers: {
        Authorization: `Bearer ${config.token}`
      }
    }
  };
  mkdirSync(dirname(targetFile), { recursive: true, mode: 0o700 });
  writeFileSync(targetFile, JSON.stringify(doc, null, 2) + '\n', {
    mode: 0o600
  });
}

/**
 * Execute an interactive single-command enrollment against a Dibs v2 hub.
 * Generates the machine token locally, posts only its SHA-256, displays the
 * 12-char match code, and polls until approved (unless `noWait` is true).
 *
 * @param {Object} options
 * @param {string} options.url
 * @param {string} [options.actor]
 * @param {string} [options.configPath]
 * @param {boolean} [options.noWait]
 * @param {number} [options.pollMs]
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.send]
 * @param {(line: string) => void} [options.log]
 * @returns {Promise<{status: 'pending', request_id: string, match_code: string} | {status: 'approved', config: ClientConfig, match_code: string}>}
 */
export async function joinHub({
  url,
  actor = hostname()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-'),
  configPath = defaultClientConfigPath(),
  noWait = false,
  pollMs = 1500,
  timeoutMs = 5 * 60 * 1000,
  send = fetch,
  log = console.log
}) {
  const base = url.replace(/\/$/, '');
  const token = randomBytes(32).toString('hex');
  const tokenSha256 = hashToken(token);

  const startRes = await send(`${base}/enroll/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actor, token_sha256: tokenSha256 })
  });
  if (!startRes.ok) {
    throw new Error(
      `Enrollment failed (${startRes.status}): ${await startRes.text()}`
    );
  }
  const started = /** @type {{request_id: string, match_code: string}} */ (
    await startRes.json()
  );
  log(
    `Match code: ${started.match_code}\nApprove at: ${base}/admin (request_id=${started.request_id})`
  );
  if (noWait) {
    return { status: 'pending', ...started };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const statusRes = await send(`${base}/enroll/status/${started.request_id}`);
    if (statusRes.status === 200) {
      const approved = /** @type {{actor: string, project_id?: string}} */ (
        await statusRes.json()
      );
      /** @type {ClientConfig} */
      const saved = {
        url: base,
        actor: approved.actor,
        token,
        project_id: approved.project_id
      };
      saveClientConfig(configPath, saved);
      log(`Connected as ${saved.actor}. Credentials saved to ${configPath}`);
      return {
        status: 'approved',
        config: saved,
        match_code: started.match_code
      };
    }
    if (statusRes.status === 403) {
      throw new Error('Enrollment request was denied by the hub owner.');
    }
    if (statusRes.status === 410) {
      throw new Error('Enrollment request expired before approval.');
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error('Timed out waiting for owner approval.');
}

/**
 * Call a Dibs v2 hub `/v0/beads/*` route using saved client credentials.
 *
 * @param {ClientConfig} config
 * @param {string} space
 * @param {string} method
 * @param {string} path
 * @param {Object} [body]
 * @param {typeof fetch} [send]
 */
export async function hubRequest(
  config,
  space,
  method,
  path,
  body,
  send = fetch
) {
  const base = config.url.replace(/\/$/, '');
  const prefix = space === 'work' ? '/v0/beads' : `/${space}/v0/beads`;
  const res = await send(`${base}${prefix}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : undefined;
  if (!res.ok) {
    const detail =
      parsed && typeof parsed === 'object' && 'detail' in parsed
        ? String(parsed.detail)
        : text || `HTTP ${res.status}`;
    throw new Error(`${res.status}: ${detail}`);
  }
  return parsed;
}

/**
 * Run the standalone `dibs` CLI.
 *
 * @param {string[]} argv
 * @param {{send?: typeof fetch, log?: (line: string) => void}} [io]
 */
export async function runCli(argv, io = {}) {
  const send = io.send ?? fetch;
  const log = io.log ?? console.log;
  const { positional, flags } = parseArgs(argv);
  const space = typeof flags.space === 'string' ? flags.space : 'work';
  const configPath = defaultClientConfigPath(
    typeof flags.config === 'string' && positional[0] !== 'serve'
      ? flags.config
      : undefined
  );
  const [command, ...rest] = positional;

  if (!command || command === 'help' || flags.help || flags.h) {
    log(
      [
        'Dibs — shared to-do list for you and your AI agents (SQLite WAL)',
        '',
        'Server:',
        '  dibs serve [--data <dir>] [--host 127.0.0.1] [--port 8080] [--config dibs.toml]',
        '',
        'Onboarding:',
        '  dibs join <hub-url> [--name <actor>] [--setup-mcp]',
        '  dibs health',
        '',
        'Tasks (pass --space <name> for custom spaces, --json for raw JSON):',
        '  dibs ready [--limit 25] [--label <label>]',
        '  dibs list [--status open|in_progress|closed] [--limit 50]',
        '  dibs show <id>',
        '  dibs create <title> [-d <desc>] [--acceptance <done>] [-p 0-4] [-l a,b]',
        '  dibs claim <id> | dibs claim-next [--label <label>]',
        '  dibs release <id> [--reason <why>]',
        '  dibs close <id> [--reason <outcome>] [--force]',
        '  dibs reopen <id>',
        '  dibs comment <id> <text>',
        '  dibs dep add|remove <id> <depends-on-id>'
      ].join('\n')
    );
    return;
  }

  if (command === 'serve') {
    const dataDir =
      typeof flags.data === 'string'
        ? flags.data
        : (process.env.DIBS_DATA_DIR ??
          join(homedir(), '.local', 'share', 'dibs'));
    const host =
      typeof flags.host === 'string'
        ? flags.host
        : (process.env.DIBS_HOST ?? '127.0.0.1');
    const port = Number(
      typeof flags.port === 'string'
        ? flags.port
        : (process.env.DIBS_PORT ?? 8080)
    );
    const configFile =
      typeof flags.config === 'string' ? flags.config : undefined;
    const hub = createStandaloneHub({ dataDir, configFile });
    const server = await hub.listen(port, host);
    const addr = server.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : port;
    const baseUrl = `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`;
    log(
      `Dibs v2 hub listening on ${baseUrl} (SQLite WAL: ${dataDir}/dibs.sqlite)`
    );
    if (hub.generatedOwnerKey) {
      log(`Owner key (save once): ${hub.generatedOwnerKey}`);
    }
    log(`Admin UI:   ${baseUrl}/admin`);
    log(`Join cmd:   dibs join ${baseUrl}`);
    return { hub, server };
  }

  if (command === 'join') {
    const targetUrl = rest[0];
    if (!targetUrl) throw new Error('Usage: dibs join <hub-url>');
    const result = await joinHub({
      url: targetUrl,
      actor: typeof flags.name === 'string' ? flags.name : undefined,
      configPath,
      noWait: flags['no-wait'] === true,
      send,
      log
    });
    if (result.status === 'approved' && flags['setup-mcp'] === true) {
      const mcpTarget =
        typeof flags['mcp-file'] === 'string'
          ? flags['mcp-file']
          : join(homedir(), '.claude.json');
      registerMcpConfig(mcpTarget, result.config);
      log(`Registered MCP server 'dibs' in ${mcpTarget}`);
    }
    return result;
  }

  const config = loadClientConfig(configPath);
  const asJson = flags.json === true;

  if (command === 'health') {
    const res = await send(`${config.url.replace(/\/$/, '')}/health`);
    const health = await res.json();
    const ctx = await hubRequest(
      config,
      space,
      'GET',
      '/context',
      undefined,
      send
    );
    const out = {
      connected: true,
      actor: config.actor,
      ...health,
      context: ctx
    };
    log(
      asJson
        ? JSON.stringify(out, null, 2)
        : `connected=true actor=${config.actor} engine=${health.engine} spaces=${health.spaces.join(',')}`
    );
    return out;
  }

  if (command === 'ready') {
    const params = new URLSearchParams();
    if (flags.limit) params.set('limit', String(flags.limit));
    if (flags.label) params.set('label', String(flags.label));
    const qs = params.size ? `?${params}` : '';
    const page = await hubRequest(
      config,
      space,
      'GET',
      `/ready${qs}`,
      undefined,
      send
    );
    if (asJson) {
      log(JSON.stringify(page, null, 2));
    } else if (!page.items.length) {
      log('No ready work');
    } else {
      for (const row of page.items) {
        log(`${row.id} [P${row.priority}] [${row.issue_type}] ${row.title}`);
      }
    }
    return page;
  }

  if (command === 'list') {
    const params = new URLSearchParams();
    if (flags.status) params.set('status', String(flags.status));
    if (flags.label) params.set('label', String(flags.label));
    if (flags.limit) params.set('limit', String(flags.limit));
    const qs = params.size ? `?${params}` : '';
    const page = await hubRequest(
      config,
      space,
      'GET',
      `/issues${qs}`,
      undefined,
      send
    );
    if (asJson) {
      log(JSON.stringify(page, null, 2));
    } else {
      for (const row of page.items) {
        log(`${row.id} [${row.status}] [P${row.priority}] ${row.title}`);
      }
    }
    return page;
  }

  if (command === 'show') {
    const id = rest[0];
    if (!id) throw new Error('Usage: dibs show <id>');
    const item = await hubRequest(
      config,
      space,
      'GET',
      `/issues/${encodeURIComponent(id)}?include_comments=true&include_dependents=true`,
      undefined,
      send
    );
    log(JSON.stringify(item, null, 2));
    return item;
  }

  if (command === 'create') {
    const title = rest.join(' ').trim();
    if (!title) throw new Error('Usage: dibs create <title>');
    const rawLabels = flags.l ?? flags.label ?? flags.labels;
    const labels =
      rawLabels === undefined || rawLabels === true
        ? undefined
        : (Array.isArray(rawLabels) ? rawLabels : [String(rawLabels)])
            .flatMap((v) => v.split(','))
            .map((v) => v.trim())
            .filter(Boolean);
    const created = await hubRequest(
      config,
      space,
      'POST',
      '/issues',
      {
        title,
        description:
          typeof flags.d === 'string'
            ? flags.d
            : typeof flags.description === 'string'
              ? flags.description
              : '',
        acceptance_criteria:
          typeof flags.acceptance === 'string' ? flags.acceptance : undefined,
        priority:
          flags.p !== undefined
            ? Number(flags.p)
            : flags.priority !== undefined
              ? Number(flags.priority)
              : 2,
        issue_type:
          typeof flags.t === 'string'
            ? flags.t
            : typeof flags.type === 'string'
              ? flags.type
              : 'task',
        ...(labels?.length ? { labels } : {})
      },
      send
    );
    log(
      flags.silent
        ? created.id
        : asJson
          ? JSON.stringify(created, null, 2)
          : `Created ${created.id}: ${created.title}`
    );
    return created;
  }

  if (command === 'claim') {
    const id = rest[0];
    if (!id) throw new Error('Usage: dibs claim <id>');
    const claimed = await hubRequest(
      config,
      space,
      'POST',
      `/issues/${encodeURIComponent(id)}:claim`,
      {},
      send
    );
    log(
      asJson
        ? JSON.stringify(claimed, null, 2)
        : `Claimed ${claimed.id} (${claimed.assignee})`
    );
    return claimed;
  }

  if (command === 'claim-next') {
    const params = new URLSearchParams();
    if (flags.label) params.set('label', String(flags.label));
    const qs = params.size ? `?${params}` : '';
    const claimed = await hubRequest(
      config,
      space,
      'POST',
      `/issues:claimNext${qs}`,
      {},
      send
    );
    log(
      asJson
        ? JSON.stringify(claimed, null, 2)
        : `Claimed ${claimed.id}: ${claimed.title}`
    );
    return claimed;
  }

  if (command === 'release') {
    const id = rest[0];
    if (!id) throw new Error('Usage: dibs release <id>');
    const released = await hubRequest(
      config,
      space,
      'POST',
      `/issues/${encodeURIComponent(id)}:release`,
      {
        ...(typeof flags.reason === 'string' ? { reason: flags.reason } : {})
      },
      send
    );
    log(asJson ? JSON.stringify(released, null, 2) : `Released ${released.id}`);
    return released;
  }

  if (command === 'close') {
    const id = rest[0];
    if (!id) throw new Error('Usage: dibs close <id>');
    const closed = await hubRequest(
      config,
      space,
      'POST',
      `/issues/${encodeURIComponent(id)}:close`,
      {
        reason: typeof flags.reason === 'string' ? flags.reason : '',
        force: flags.force === true
      },
      send
    );
    log(asJson ? JSON.stringify(closed, null, 2) : `Closed ${closed.id}`);
    return closed;
  }

  if (command === 'reopen') {
    const id = rest[0];
    if (!id) throw new Error('Usage: dibs reopen <id>');
    const reopened = await hubRequest(
      config,
      space,
      'POST',
      `/issues/${encodeURIComponent(id)}:reopen`,
      {},
      send
    );
    log(asJson ? JSON.stringify(reopened, null, 2) : `Reopened ${reopened.id}`);
    return reopened;
  }

  if (command === 'comment') {
    const [id, ...words] = rest;
    const text = words.join(' ').trim();
    if (!id || !text) throw new Error('Usage: dibs comment <id> <text>');
    const comment = await hubRequest(
      config,
      space,
      'POST',
      `/issues/${encodeURIComponent(id)}/comments`,
      { text },
      send
    );
    log(asJson ? JSON.stringify(comment, null, 2) : `Commented on ${id}`);
    return comment;
  }

  if (command === 'dep') {
    const [sub, id, dependsOn] = rest;
    if (!['add', 'remove'].includes(sub) || !id || !dependsOn) {
      throw new Error('Usage: dibs dep add|remove <id> <depends-on-id>');
    }
    const result = await hubRequest(
      config,
      space,
      'POST',
      sub === 'add' ? '/dependencies:add' : '/dependencies:remove',
      { issue_id: id, depends_on_id: dependsOn, type: 'blocks' },
      send
    );
    log(
      asJson
        ? JSON.stringify(result, null, 2)
        : `${sub === 'add' ? 'Added' : 'Removed'} dependency ${id} -> ${dependsOn}`
    );
    return result;
  }

  throw new Error(`Unknown command: ${command}. Run 'dibs help'.`);
}

/** @param {string | undefined} path */
function isEntryPoint(path) {
  if (!path) return false;
  try {
    // npm bin entries are symlinks; argv[1] keeps the link, import.meta.url does not.
    return realpathSync(path) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1])) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
