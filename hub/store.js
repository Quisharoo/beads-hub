import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseGate } from './human-gate.js';
import { refusal } from './policy.js';
import { ToolError, workTools } from './tools.js';

/** @import { Policy } from './policy.js' */

export const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const SPACE_NAME = /^[a-z][a-z0-9-]{1,31}$/;
const RESERVED_SPACES = new Set([
  'admin',
  'approve',
  'auth',
  'client',
  'enroll',
  'health',
  'install',
  'mcp',
  'oauth',
  'spaces',
  'tools',
  'v0'
]);

/**
 * @typedef {Object} StoreEvent
 * @property {'issue.created' | 'issue.updated' | 'issue.claimed' | 'issue.released' | 'issue.closed' | 'issue.reopened' | 'gate.created' | 'gate.resolved'} type
 * @property {string} space
 * @property {string} id
 * @property {string} actor
 * @property {string} at
 * @property {string} [status]
 * @property {string[]} [labels]
 */

/**
 * @typedef {Object} SpaceRecord
 * @property {string} id
 * @property {string} org_id
 * @property {string} project_id
 * @property {string} prefix
 * @property {string[]} tools
 * @property {Policy} policy
 * @property {string} created_at
 */

/**
 * @typedef {Object} IssueRecord
 * @property {string} id
 * @property {string} space_id
 * @property {string} title
 * @property {string} description
 * @property {string} notes
 * @property {string} acceptance_criteria
 * @property {string} status
 * @property {string} issue_type
 * @property {string | null} await_type
 * @property {number} priority
 * @property {string | null} assignee
 * @property {string} owner
 * @property {number | null} lease_expires_at
 * @property {string} revision
 * @property {string | null} external_ref
 * @property {Record<string, unknown> | null} metadata
 * @property {string | null} close_reason
 * @property {string} created_at
 * @property {string} updated_at
 * @property {string | null} closed_at
 * @property {string[]} labels
 * @property {Array<{id: number, author: string, text: string, created_at: string}>} [comments]
 * @property {Array<{id: string, dependency_type: string}>} [dependencies]
 * @property {Array<{id: string, dependency_type: string}>} [dependents]
 */

/**
 * @typedef {Object} IdentityRecord
 * @property {string} actor
 * @property {string[]} tools
 * @property {Record<string, string[]>} grants
 * @property {string} created_at
 */

/** @param {string} value */
export function hashToken(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** @param {string} prefix */
function makeIssueId(prefix) {
  return `${prefix}-${randomBytes(3).toString('hex')}`;
}

/**
 * Minimal TOML parser supporting sections (`[section]`, `[a.b]`),
 * strings, booleans, integers, and string arrays for single-file
 * `dibs.toml` bootstrapping.
 *
 * @param {string} source
 * @returns {Record<string, unknown>}
 */
export function parseSimpleToml(source) {
  /** @type {Record<string, unknown>} */
  const root = {};
  /** @type {Record<string, unknown>} */
  let current = root;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      const path = line
        .slice(1, -1)
        .trim()
        .split('.')
        .map((part) => part.trim());
      current = root;
      for (const segment of path) {
        if (!segment || segment === '__proto__' || segment === 'constructor') {
          throw new Error(`Invalid TOML section: ${line}`);
        }
        const next = current[segment];
        if (!next || typeof next !== 'object' || Array.isArray(next)) {
          /** @type {Record<string, unknown>} */
          const created = {};
          current[segment] = created;
          current = created;
        } else {
          current = /** @type {Record<string, unknown>} */ (next);
        }
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) throw new Error(`Invalid TOML line: ${line}`);
    const key = line.slice(0, eq).trim();
    if (!key || key === '__proto__' || key === 'constructor') {
      throw new Error(`Invalid TOML key: ${key}`);
    }
    current[key] = parseTomlValue(line.slice(eq + 1).trim());
  }
  return root;
}

/** @param {string} line */
function stripTomlComment(line) {
  let inQuotes = false;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuotes) {
      if (ch === '\\' && quote === '"') escaped = true;
      else if (ch === quote) inQuotes = false;
    } else if (ch === '"' || ch === "'") {
      inQuotes = true;
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

/**
 * @param {string} raw
 * @returns {unknown}
 */
function parseTomlValue(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+$/.test(raw)) return Number.parseInt(raw, 10);
  if (raw.startsWith('"') && raw.endsWith('"')) return JSON.parse(raw);
  if (raw.startsWith("'") && raw.endsWith("'")) return raw.slice(1, -1);
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const inner = raw.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let current = '';
    let inQuotes = false;
    let quote = '';
    let escaped = false;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (escaped) {
        current += ch;
        escaped = false;
        continue;
      }
      if (inQuotes) {
        current += ch;
        if (ch === '\\' && quote === '"') escaped = true;
        else if (ch === quote) inQuotes = false;
      } else if (ch === '"' || ch === "'") {
        inQuotes = true;
        quote = ch;
        current += ch;
      } else if (ch === ',') {
        if (current.trim()) items.push(parseTomlValue(current.trim()));
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) items.push(parseTomlValue(current.trim()));
    return items;
  }
  throw new Error(`Unsupported TOML value: ${raw}`);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT 'default',
  project_id TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL DEFAULT 'dibs',
  tools_json TEXT NOT NULL,
  policy_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issues (
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  acceptance_criteria TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  issue_type TEXT NOT NULL DEFAULT 'task',
  await_type TEXT,
  priority INTEGER NOT NULL DEFAULT 2,
  assignee TEXT,
  owner TEXT NOT NULL DEFAULT '',
  lease_expires_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  external_ref TEXT,
  metadata_json TEXT,
  close_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  PRIMARY KEY (space_id, id),
  FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_issues_ready
  ON issues (space_id, status, priority, created_at);
CREATE INDEX IF NOT EXISTS idx_issues_assignee
  ON issues (space_id, assignee);
CREATE INDEX IF NOT EXISTS idx_issues_type
  ON issues (space_id, issue_type);
CREATE INDEX IF NOT EXISTS idx_issues_updated
  ON issues (space_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_issues_lease
  ON issues (space_id, lease_expires_at);

CREATE TABLE IF NOT EXISTS issue_labels (
  space_id TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  label TEXT NOT NULL,
  PRIMARY KEY (space_id, issue_id, label),
  FOREIGN KEY (space_id, issue_id) REFERENCES issues(space_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_issue_labels_lookup
  ON issue_labels (space_id, label);

CREATE TABLE IF NOT EXISTS dependencies (
  space_id TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  depends_on_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'blocks',
  created_at TEXT NOT NULL,
  PRIMARY KEY (space_id, issue_id, depends_on_id, type),
  FOREIGN KEY (space_id, issue_id) REFERENCES issues(space_id, id) ON DELETE CASCADE,
  FOREIGN KEY (space_id, depends_on_id) REFERENCES issues(space_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_dependencies_target
  ON dependencies (space_id, depends_on_id, type);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  space_id TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (space_id, issue_id) REFERENCES issues(space_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_comments_issue
  ON comments (space_id, issue_id);

CREATE TABLE IF NOT EXISTS memories (
  space_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  author TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (space_id, key),
  FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS identities (
  actor TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL UNIQUE,
  previous_sha256 TEXT,
  tools_json TEXT NOT NULL,
  grants_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_identities_prev
  ON identities (previous_sha256);

CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  space_id TEXT NOT NULL,
  type TEXT NOT NULL,
  issue_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_space
  ON events (space_id, seq);
`;

/**
 * Policy allowlists name machines; session suffixes (`alice/codex/<hash>`)
 * stay on stored attribution but never on policy checks.
 *
 * @param {string} actor
 */
function machineOf(actor) {
  return actor.split('/')[0];
}

/**
 * Native SQLite (WAL) store for Dibs v2.
 *
 * Replaces Dolt, patched `bd serve`, per-space OS processes, and fragmented
 * JSON config files with a single embedded database file.
 *
 * @param {string} dbPath - SQLite path or `:memory:`.
 * @param {{now?: () => number, leaseMs?: number, onEvent?: (event: StoreEvent) => void}} [options]
 */
export function openStore(dbPath, options = {}) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(dbPath);
  const nowMs = options.now ?? Date.now;
  const defaultLeaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const onEvent = options.onEvent;

  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);

  const isoNow = () => new Date(nowMs()).toISOString();

  /**
   * Run `fn` inside an IMMEDIATE transaction so concurrent claim/update checks
   * serialize cleanly without SQLITE_BUSY write-upgrade deadlocks.
   *
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  /** @param {StoreEvent} event */
  function recordEvent(event) {
    db.prepare(
      'INSERT INTO events (space_id, type, issue_id, actor, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      event.space,
      event.type,
      event.id,
      event.actor,
      JSON.stringify(event),
      event.at
    );
    if (onEvent) {
      try {
        onEvent(event);
      } catch (error) {
        console.error('store_event_hook_failed type=%s', event.type, error);
      }
    }
  }

  // Ensure default 'work' space exists on first open.
  const existingWork = db
    .prepare('SELECT id FROM spaces WHERE id = ?')
    .get('work');
  if (!existingWork) {
    db.prepare(
      'INSERT INTO spaces (id, org_id, project_id, prefix, tools_json, policy_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'work',
      'default',
      randomUUID(),
      'dibs',
      JSON.stringify(workTools),
      JSON.stringify({ require_acceptance: false }),
      isoNow()
    );
  }

  /**
   * @param {Record<string, unknown>} row
   * @returns {SpaceRecord}
   */
  function hydrateSpace(row) {
    return {
      id: String(row.id),
      org_id: String(row.org_id),
      project_id: String(row.project_id),
      prefix: String(row.prefix),
      tools: JSON.parse(String(row.tools_json)),
      policy: {
        require_acceptance: false,
        ...JSON.parse(String(row.policy_json))
      },
      created_at: String(row.created_at)
    };
  }

  /**
   * @param {string} spaceId
   * @returns {SpaceRecord}
   */
  function requireSpace(spaceId) {
    const row = db.prepare('SELECT * FROM spaces WHERE id = ?').get(spaceId);
    if (!row) throw new ToolError(`Unknown space: ${spaceId}`, 404);
    return hydrateSpace(row);
  }

  /**
   * @param {string} spaceId
   * @param {string} issueId
   * @returns {string[]}
   */
  function labelsOf(spaceId, issueId) {
    return db
      .prepare(
        'SELECT label FROM issue_labels WHERE space_id = ? AND issue_id = ? ORDER BY label'
      )
      .all(spaceId, issueId)
      .map((row) => String(row.label));
  }

  /**
   * @param {Record<string, unknown>} row
   * @param {{includeComments?: boolean, includeDependencies?: boolean, includeDependents?: boolean}} [opts]
   * @returns {IssueRecord}
   */
  function hydrateIssue(row, opts = {}) {
    const spaceId = String(row.space_id);
    const id = String(row.id);
    /** @type {IssueRecord} */
    const issue = {
      id,
      space_id: spaceId,
      title: String(row.title),
      description: String(row.description),
      notes: String(row.notes),
      acceptance_criteria: String(row.acceptance_criteria),
      status: String(row.status),
      issue_type: String(row.issue_type),
      await_type: row.await_type === null ? null : String(row.await_type),
      priority: Number(row.priority),
      assignee: row.assignee === null ? null : String(row.assignee),
      owner: String(row.owner),
      lease_expires_at:
        row.lease_expires_at === null ? null : Number(row.lease_expires_at),
      revision: String(row.revision),
      external_ref: row.external_ref === null ? null : String(row.external_ref),
      metadata:
        row.metadata_json === null
          ? null
          : JSON.parse(String(row.metadata_json)),
      close_reason: row.close_reason === null ? null : String(row.close_reason),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
      closed_at: row.closed_at === null ? null : String(row.closed_at),
      labels: labelsOf(spaceId, id)
    };
    if (opts.includeComments) {
      issue.comments = db
        .prepare(
          'SELECT id, author, text, created_at FROM comments WHERE space_id = ? AND issue_id = ? ORDER BY id ASC'
        )
        .all(spaceId, id)
        .map((c) => ({
          id: Number(c.id),
          author: String(c.author),
          text: String(c.text),
          created_at: String(c.created_at)
        }));
    }
    if (opts.includeDependencies) {
      issue.dependencies = db
        .prepare(
          'SELECT depends_on_id, type FROM dependencies WHERE space_id = ? AND issue_id = ? ORDER BY depends_on_id'
        )
        .all(spaceId, id)
        .map((d) => ({
          id: String(d.depends_on_id),
          dependency_type: String(d.type)
        }));
    }
    if (opts.includeDependents) {
      issue.dependents = db
        .prepare(
          'SELECT issue_id, type FROM dependencies WHERE space_id = ? AND depends_on_id = ? ORDER BY issue_id'
        )
        .all(spaceId, id)
        .map((d) => ({
          id: String(d.issue_id),
          dependency_type: String(d.type)
        }));
    }
    return issue;
  }

  /**
   * Check whether adding `issueId -> dependsOnId` creates a blocking cycle.
   *
   * @param {string} spaceId
   * @param {string} issueId
   * @param {string} dependsOnId
   */
  function createsCycle(spaceId, issueId, dependsOnId) {
    if (issueId === dependsOnId) return true;
    const seen = new Set([dependsOnId]);
    const queue = [dependsOnId];
    const stmt = db.prepare(
      "SELECT depends_on_id FROM dependencies WHERE space_id = ? AND issue_id = ? AND type = 'blocks'"
    );
    while (queue.length) {
      const current = queue.shift();
      if (!current) continue;
      for (const row of stmt.all(spaceId, current)) {
        const next = String(row.depends_on_id);
        if (next === issueId) return true;
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  }

  /**
   * @param {string} spaceId
   * @param {string} issueId
   * @param {string[]} labels
   */
  function addLabelsInternal(spaceId, issueId, labels) {
    const stmt = db.prepare(
      'INSERT OR IGNORE INTO issue_labels (space_id, issue_id, label) VALUES (?, ?, ?)'
    );
    for (const label of labels) {
      if (label) stmt.run(spaceId, issueId, label);
    }
  }

  /**
   * @param {string} spaceId
   * @param {string} issueId
   * @param {string[]} labels
   */
  function removeLabelsInternal(spaceId, issueId, labels) {
    const stmt = db.prepare(
      'DELETE FROM issue_labels WHERE space_id = ? AND issue_id = ? AND label = ?'
    );
    for (const label of labels) {
      stmt.run(spaceId, issueId, label);
    }
  }

  // ---- Spaces ----

  /**
   * @param {Object} input
   * @param {string} input.id
   * @param {string} [input.org_id]
   * @param {string} [input.prefix]
   * @param {string[]} [input.tools]
   * @param {Partial<Policy>} [input.policy]
   */
  function createSpace({
    id,
    org_id = 'default',
    prefix,
    tools = workTools,
    policy = {}
  }) {
    if (!SPACE_NAME.test(id) || RESERVED_SPACES.has(id)) {
      throw new ToolError(`Invalid or reserved space name: ${id}`, 400);
    }
    const existing = db.prepare('SELECT id FROM spaces WHERE id = ?').get(id);
    if (existing) throw new ToolError(`Space already exists: ${id}`, 409);
    const createdAt = isoNow();
    db.prepare(
      'INSERT INTO spaces (id, org_id, project_id, prefix, tools_json, policy_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id,
      org_id,
      randomUUID(),
      prefix ?? id,
      JSON.stringify(tools),
      JSON.stringify({ require_acceptance: false, ...policy }),
      createdAt
    );
    return requireSpace(id);
  }

  function listSpaces() {
    return db
      .prepare('SELECT * FROM spaces ORDER BY id ASC')
      .all()
      .map(hydrateSpace);
  }

  /** @param {string} spaceId */
  function deleteSpace(spaceId) {
    if (spaceId === 'work') {
      throw new ToolError('Cannot delete the default work space.', 400);
    }
    const info = db.prepare('DELETE FROM spaces WHERE id = ?').run(spaceId);
    if (info.changes === 0) {
      throw new ToolError(`Unknown space: ${spaceId}`, 404);
    }
  }

  /**
   * @param {string} spaceId
   * @param {Partial<Policy>} policy
   */
  function updateSpacePolicy(spaceId, policy) {
    requireSpace(spaceId);
    const merged = { require_acceptance: false, ...policy };
    db.prepare('UPDATE spaces SET policy_json = ? WHERE id = ?').run(
      JSON.stringify(merged),
      spaceId
    );
    return requireSpace(spaceId);
  }

  // ---- Issues ----

  /**
   * @param {string} spaceId
   * @param {Record<string, unknown>} input
   * @param {string} actor
   * @param {{skipPolicy?: boolean}} [opts]
   */
  function createIssue(spaceId, input, actor, opts = {}) {
    const space = requireSpace(spaceId);
    if (!opts.skipPolicy) {
      const reason = refusal(
        space.policy,
        'issues.create',
        input,
        machineOf(actor)
      );
      if (reason) throw new ToolError(reason, 400);
    }
    if (input.await_type === 'human') {
      const { error } = parseGate(String(input.description ?? ''));
      if (error) {
        throw new ToolError(
          'Principle 5. Give the owner a complete human gate. ' + error,
          400
        );
      }
    }
    const title = String(input.title ?? '').trim();
    if (!title) throw new ToolError('Title is required.', 400);

    const created = tx(() => {
      const id =
        typeof input.id === 'string' && input.id.trim()
          ? input.id.trim()
          : makeIssueId(space.prefix);
      const at = isoNow();
      const labels = Array.isArray(input.labels)
        ? input.labels.map(String)
        : [];
      const issueType = String(input.issue_type ?? 'task');
      const awaitType =
        input.await_type === undefined || input.await_type === null
          ? null
          : String(input.await_type);
      const priority = typeof input.priority === 'number' ? input.priority : 2;
      const status = String(input.status ?? 'open');
      // Attribution comes from authentication, never from the request.
      const owner = actor;
      const machine = machineOf(actor);
      if (
        input.assignee &&
        input.assignee !== actor &&
        input.assignee !== machine
      ) {
        throw new ToolError('Assignee must be the authenticated actor.', 403);
      }
      const metadataJson =
        input.metadata === undefined || input.metadata === null
          ? null
          : JSON.stringify(input.metadata);

      try {
        db.prepare(
          `INSERT INTO issues (
            space_id, id, title, description, notes, acceptance_criteria,
            status, issue_type, await_type, priority, assignee, owner,
            lease_expires_at, revision, external_ref, metadata_json,
            close_reason, created_at, updated_at, closed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
        ).run(
          spaceId,
          id,
          title,
          String(input.description ?? ''),
          String(input.notes ?? ''),
          String(input.acceptance_criteria ?? ''),
          status,
          issueType,
          awaitType,
          priority,
          input.assignee ? String(input.assignee) : null,
          owner,
          null,
          input.external_ref ? String(input.external_ref) : null,
          metadataJson,
          input.close_reason ? String(input.close_reason) : null,
          at,
          at,
          status === 'closed' ? at : null
        );
      } catch (error) {
        if (String(error).includes('UNIQUE')) {
          throw new ToolError(`Issue already exists: ${id}`, 409);
        }
        throw error;
      }

      addLabelsInternal(spaceId, id, labels);

      if (Array.isArray(input.dependencies)) {
        const depStmt = db.prepare(
          'INSERT OR IGNORE INTO dependencies (space_id, issue_id, depends_on_id, type, created_at) VALUES (?, ?, ?, ?, ?)'
        );
        for (const rawDep of input.dependencies) {
          if (!rawDep || typeof rawDep !== 'object') continue;
          const dep = /** @type {Record<string, unknown>} */ (rawDep);
          const targetId = String(dep.target_id ?? dep.depends_on_id ?? '');
          const depType = String(dep.type ?? 'blocks');
          if (!targetId) continue;
          const from = dep.reverse ? targetId : id;
          const to = dep.reverse ? id : targetId;
          if (depType === 'blocks' && createsCycle(spaceId, from, to)) {
            throw new ToolError(
              `Dependency cycle detected between ${from} and ${to}`,
              400
            );
          }
          depStmt.run(spaceId, from, to, depType, at);
        }
      }

      const row = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!row) throw new ToolError('Failed to load created issue.', 500);
      return hydrateIssue(row, {
        includeDependencies: true,
        includeDependents: true
      });
    });

    recordEvent({
      type:
        created.issue_type === 'gate' && created.await_type === 'human'
          ? 'gate.created'
          : 'issue.created',
      space: spaceId,
      id: created.id,
      actor,
      at: created.created_at,
      status: created.status,
      labels: created.labels
    });
    return created;
  }

  /**
   * @param {string} spaceId
   * @param {string} id
   * @param {{includeComments?: boolean, includeDependencies?: boolean, includeDependents?: boolean}} [opts]
   */
  function getIssue(spaceId, id, opts = {}) {
    requireSpace(spaceId);
    const row = db
      .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
      .get(spaceId, id);
    if (!row) throw new ToolError(`Issue not found: ${id}`, 404);
    return hydrateIssue(row, opts);
  }

  /**
   * @param {string} spaceId
   * @param {Object} [filters]
   * @param {string} [filters.status]
   * @param {string} [filters.type]
   * @param {string} [filters.exclude_type]
   * @param {string} [filters.assignee]
   * @param {string} [filters.label]
   * @param {string} [filters.updated_after]
   * @param {string[]} [filters.ids]
   * @param {string} [filters.q]
   * @param {number} [filters.limit]
   */
  function listIssues(spaceId, filters = {}) {
    requireSpace(spaceId);
    const clauses = ['i.space_id = ?'];
    /** @type {Array<string | number>} */
    const params = [spaceId];

    if (filters.status) {
      clauses.push('i.status = ?');
      params.push(filters.status);
    }
    if (filters.type) {
      clauses.push('i.issue_type = ?');
      params.push(filters.type);
    }
    if (filters.exclude_type) {
      clauses.push('i.issue_type != ?');
      params.push(filters.exclude_type);
    }
    if (filters.assignee) {
      clauses.push('i.assignee = ?');
      params.push(filters.assignee);
    }
    if (filters.label) {
      clauses.push(
        'EXISTS (SELECT 1 FROM issue_labels l WHERE l.space_id = i.space_id AND l.issue_id = i.id AND l.label = ?)'
      );
      params.push(filters.label);
    }
    if (filters.updated_after) {
      clauses.push('i.updated_at >= ?');
      params.push(filters.updated_after);
    }
    if (filters.ids?.length) {
      clauses.push(`i.id IN (${filters.ids.map(() => '?').join(',')})`);
      params.push(...filters.ids);
    }
    if (filters.q) {
      clauses.push('(i.title LIKE ? OR i.description LIKE ? OR i.id LIKE ?)');
      const like = `%${filters.q}%`;
      params.push(like, like, like);
    }

    const limit = Math.max(1, Math.min(filters.limit ?? 100, 1000));
    const sql = `SELECT i.* FROM issues i WHERE ${clauses.join(' AND ')} ORDER BY i.priority ASC, i.created_at ASC LIMIT ?`;
    const rows = db.prepare(sql).all(...params, limit + 1);
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map((row) => hydrateIssue(row));
    return { items, has_more: hasMore };
  }

  /**
   * List unblocked issues ready for work in `spaceId`.
   *
   * @param {string} spaceId
   * @param {{limit?: number, label?: string, type?: string, exclude_type?: string, unassigned?: boolean, priority?: number}} [filters]
   */
  function readyIssues(spaceId, filters = {}) {
    requireSpace(spaceId);
    const now = nowMs();
    const clauses = [
      'i.space_id = ?',
      "i.status = 'open'",
      '(i.assignee IS NULL OR (i.lease_expires_at IS NOT NULL AND i.lease_expires_at <= ?))',
      `NOT EXISTS (
        SELECT 1 FROM dependencies d
        JOIN issues b ON b.space_id = d.space_id AND b.id = d.depends_on_id
        WHERE d.space_id = i.space_id AND d.issue_id = i.id AND d.type = 'blocks' AND b.status != 'closed'
      )`
    ];
    /** @type {Array<string | number>} */
    const params = [spaceId, now];

    if (filters.type) {
      clauses.push('i.issue_type = ?');
      params.push(filters.type);
    } else {
      clauses.push("i.issue_type NOT IN ('epic', 'gate')");
    }
    if (filters.exclude_type) {
      clauses.push('i.issue_type != ?');
      params.push(filters.exclude_type);
    }
    if (filters.label) {
      clauses.push(
        'EXISTS (SELECT 1 FROM issue_labels l WHERE l.space_id = i.space_id AND l.issue_id = i.id AND l.label = ?)'
      );
      params.push(filters.label);
    }
    if (filters.priority !== undefined) {
      clauses.push('i.priority = ?');
      params.push(filters.priority);
    }

    const limit = Math.max(1, Math.min(filters.limit ?? 25, 1000));
    const sql = `SELECT i.* FROM issues i WHERE ${clauses.join(' AND ')} ORDER BY i.priority ASC, i.created_at ASC LIMIT ?`;
    const rows = db.prepare(sql).all(...params, limit + 1);
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit).map((row) => hydrateIssue(row));
    return { items, has_more: hasMore };
  }

  /**
   * @param {string} spaceId
   * @param {string} id
   * @param {Record<string, unknown>} patch
   * @param {string} actor
   * @param {{expected_version?: string, skipPolicy?: boolean}} [opts]
   */
  function updateIssue(spaceId, id, patch, actor, opts = {}) {
    const space = requireSpace(spaceId);
    if (!opts.skipPolicy) {
      const reason = refusal(
        space.policy,
        'issues.update',
        { patch },
        machineOf(actor)
      );
      if (reason) throw new ToolError(reason, 400);
    }
    // Closing has its own grant and checks; an update cannot stand in for it.
    if (patch.status === 'closed') {
      throw new ToolError('Use close to close an issue.', 400);
    }

    const updated = tx(() => {
      const row = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!row) throw new ToolError(`Issue not found: ${id}`, 404);
      if (
        opts.expected_version !== undefined &&
        String(row.revision) !== String(opts.expected_version)
      ) {
        throw new ToolError(
          `Revision conflict for ${id}: expected ${opts.expected_version}, got ${row.revision}`,
          409
        );
      }

      const nextTitle =
        patch.title !== undefined ? String(patch.title) : String(row.title);
      const nextDescription =
        patch.description !== undefined
          ? String(patch.description)
          : String(row.description);
      const nextAcceptance =
        patch.acceptance_criteria !== undefined
          ? String(patch.acceptance_criteria)
          : String(row.acceptance_criteria);
      let nextNotes =
        patch.notes !== undefined ? String(patch.notes) : String(row.notes);
      if (typeof patch.append_notes === 'string' && patch.append_notes) {
        nextNotes = nextNotes
          ? `${nextNotes}\n${patch.append_notes}`
          : patch.append_notes;
      }
      const nextPriority =
        typeof patch.priority === 'number'
          ? patch.priority
          : Number(row.priority);
      const nextStatus =
        patch.status !== undefined ? String(patch.status) : String(row.status);
      const nextMetadata =
        patch.metadata !== undefined
          ? patch.metadata === null
            ? null
            : JSON.stringify(patch.metadata)
          : row.metadata_json === null
            ? null
            : String(row.metadata_json);
      const at = isoNow();

      db.prepare(
        `UPDATE issues
         SET title = ?, description = ?, notes = ?, acceptance_criteria = ?,
             priority = ?, status = ?, metadata_json = ?,
             revision = revision + 1, updated_at = ?
         WHERE space_id = ? AND id = ?`
      ).run(
        nextTitle,
        nextDescription,
        nextNotes,
        nextAcceptance,
        nextPriority,
        nextStatus,
        nextMetadata,
        at,
        spaceId,
        id
      );

      if (Array.isArray(patch.add_labels)) {
        addLabelsInternal(spaceId, id, patch.add_labels.map(String));
      }
      if (Array.isArray(patch.remove_labels)) {
        removeLabelsInternal(spaceId, id, patch.remove_labels.map(String));
      }
      if (Array.isArray(patch.labels)) {
        db.prepare(
          'DELETE FROM issue_labels WHERE space_id = ? AND issue_id = ?'
        ).run(spaceId, id);
        addLabelsInternal(spaceId, id, patch.labels.map(String));
      }

      const fresh = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!fresh) throw new ToolError(`Issue not found: ${id}`, 404);
      return hydrateIssue(fresh);
    });

    recordEvent({
      type: 'issue.updated',
      space: spaceId,
      id: updated.id,
      actor,
      at: updated.updated_at,
      status: updated.status,
      labels: updated.labels
    });
    return updated;
  }

  /**
   * Atomically claim an issue for `actor` with a renewable lease.
   *
   * @param {string} spaceId
   * @param {string} id
   * @param {string} actor
   * @param {{leaseMs?: number}} [opts]
   */
  function claimIssue(spaceId, id, actor, opts = {}) {
    requireSpace(spaceId);
    const leaseMs = opts.leaseMs ?? defaultLeaseMs;
    const claimed = tx(() => {
      const now = nowMs();
      const at = new Date(now).toISOString();
      const expiresAt = now + leaseMs;
      const existing = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!existing) throw new ToolError(`Issue not found: ${id}`, 404);
      if (existing.status === 'closed') {
        throw new ToolError(`Cannot claim closed issue ${id}.`, 409);
      }

      const info = db
        .prepare(
          `UPDATE issues
           SET assignee = ?, status = 'in_progress', lease_expires_at = ?,
               revision = revision + 1, updated_at = ?
           WHERE space_id = ? AND id = ?
             AND status != 'closed'
             AND (assignee IS NULL OR assignee = ? OR (lease_expires_at IS NOT NULL AND lease_expires_at <= ?))`
        )
        .run(actor, expiresAt, at, spaceId, id, actor, now);

      if (info.changes === 0) {
        throw new ToolError(
          `${id} is already claimed by ${existing.assignee}.`,
          409
        );
      }
      const fresh = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!fresh) throw new ToolError(`Issue not found: ${id}`, 404);
      return hydrateIssue(fresh);
    });

    recordEvent({
      type: 'issue.claimed',
      space: spaceId,
      id: claimed.id,
      actor,
      at: claimed.updated_at,
      status: claimed.status,
      labels: claimed.labels
    });
    return claimed;
  }

  /**
   * Atomically claim the highest-priority unblocked ready issue matching filters.
   *
   * @param {string} spaceId
   * @param {string} actor
   * @param {{label?: string, type?: string, exclude_type?: string, priority?: number, leaseMs?: number}} [filters]
   */
  function claimNext(spaceId, actor, filters = {}) {
    requireSpace(spaceId);
    const leaseMs = filters.leaseMs ?? defaultLeaseMs;
    const claimed = tx(() => {
      const { items } = readyIssues(spaceId, { ...filters, limit: 1 });
      const first = items[0];
      if (!first) return null;
      const now = nowMs();
      const at = new Date(now).toISOString();
      db.prepare(
        `UPDATE issues
         SET assignee = ?, status = 'in_progress', lease_expires_at = ?,
             revision = revision + 1, updated_at = ?
         WHERE space_id = ? AND id = ?`
      ).run(actor, now + leaseMs, at, spaceId, first.id);
      const fresh = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, first.id);
      return fresh ? hydrateIssue(fresh) : null;
    });
    if (claimed) {
      recordEvent({
        type: 'issue.claimed',
        space: spaceId,
        id: claimed.id,
        actor,
        at: claimed.updated_at,
        status: claimed.status,
        labels: claimed.labels
      });
    }
    return claimed;
  }

  /**
   * @param {string} spaceId
   * @param {string} id
   * @param {string} actor
   * @param {{leaseMs?: number}} [opts]
   */
  function heartbeatIssue(spaceId, id, actor, opts = {}) {
    requireSpace(spaceId);
    const leaseMs = opts.leaseMs ?? defaultLeaseMs;
    return tx(() => {
      const now = nowMs();
      const at = new Date(now).toISOString();
      const info = db
        .prepare(
          `UPDATE issues
           SET lease_expires_at = ?, updated_at = ?
           WHERE space_id = ? AND id = ? AND assignee = ? AND status = 'in_progress'`
        )
        .run(now + leaseMs, at, spaceId, id, actor);
      if (info.changes === 0) {
        throw new ToolError(
          `Cannot renew lease on ${id}: not held by ${actor}.`,
          409
        );
      }
      const fresh = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!fresh) throw new ToolError(`Issue not found: ${id}`, 404);
      return hydrateIssue(fresh);
    });
  }

  /**
   * Release a claim. Only the current holder may release unless `expected_assignee`
   * matches the current holder and `allowAny` is true.
   *
   * @param {string} spaceId
   * @param {string} id
   * @param {string} actor
   * @param {{expected_assignee?: string, allowAny?: boolean, reason?: string}} [opts]
   */
  function releaseIssue(spaceId, id, actor, opts = {}) {
    requireSpace(spaceId);
    const released = tx(() => {
      const existing = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!existing) throw new ToolError(`Issue not found: ${id}`, 404);
      if (!existing.assignee) {
        throw new ToolError(`${id} has no active claim to release.`, 409);
      }
      const holder = String(existing.assignee);
      const target = opts.expected_assignee ?? actor;
      if (target !== actor && !opts.allowAny) {
        throw new ToolError(
          `Cannot release ${id} held by ${holder} without release grant.`,
          403
        );
      }
      if (holder !== target) {
        throw new ToolError(
          `Claim on ${id} is held by ${holder}, not ${target}.`,
          409
        );
      }
      const at = isoNow();
      const notes = opts.reason
        ? existing.notes
          ? `${existing.notes}\nReleased by ${actor}: ${opts.reason}`
          : `Released by ${actor}: ${opts.reason}`
        : String(existing.notes);
      db.prepare(
        `UPDATE issues
         SET assignee = NULL, status = 'open', lease_expires_at = NULL,
             notes = ?, revision = revision + 1, updated_at = ?
         WHERE space_id = ? AND id = ?`
      ).run(notes, at, spaceId, id);
      const fresh = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!fresh) throw new ToolError(`Issue not found: ${id}`, 404);
      return hydrateIssue(fresh);
    });

    recordEvent({
      type: 'issue.released',
      space: spaceId,
      id: released.id,
      actor,
      at: released.updated_at,
      status: released.status,
      labels: released.labels
    });
    return released;
  }

  /**
   * Reclaim all expired in-progress leases across all spaces (or one space).
   *
   * @param {string} [spaceId]
   */
  function reclaimExpired(spaceId) {
    const now = nowMs();
    const at = new Date(now).toISOString();
    const expired = tx(() => {
      const rows = spaceId
        ? db
            .prepare(
              `SELECT space_id, id, assignee FROM issues
               WHERE space_id = ? AND status = 'in_progress'
                 AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`
            )
            .all(spaceId, now)
        : db
            .prepare(
              `SELECT space_id, id, assignee FROM issues
               WHERE status = 'in_progress'
                 AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?`
            )
            .all(now);
      const update = db.prepare(
        `UPDATE issues
         SET assignee = NULL, status = 'open', lease_expires_at = NULL,
             revision = revision + 1, updated_at = ?
         WHERE space_id = ? AND id = ?`
      );
      for (const row of rows) {
        update.run(at, String(row.space_id), String(row.id));
      }
      return rows.map((row) => ({
        space: String(row.space_id),
        id: String(row.id),
        previous_assignee: String(row.assignee)
      }));
    });

    for (const item of expired) {
      recordEvent({
        type: 'issue.released',
        space: item.space,
        id: item.id,
        actor: 'reclaim',
        at,
        status: 'open'
      });
    }
    return expired;
  }

  /**
   * @param {string} spaceId
   * @param {string} id
   * @param {string} actor
   * @param {{reason?: string, force?: boolean, expected_version?: string}} [opts]
   */
  function closeIssue(spaceId, id, actor, opts = {}) {
    requireSpace(spaceId);
    const closed = tx(() => {
      const row = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!row) throw new ToolError(`Issue not found: ${id}`, 404);
      if (
        opts.expected_version !== undefined &&
        String(row.revision) !== String(opts.expected_version)
      ) {
        throw new ToolError(`Revision conflict for ${id}.`, 409);
      }
      if (!opts.force && row.issue_type !== 'gate') {
        const blocker = db
          .prepare(
            `SELECT b.id FROM dependencies d
             JOIN issues b ON b.space_id = d.space_id AND b.id = d.depends_on_id
             WHERE d.space_id = ? AND d.issue_id = ? AND d.type = 'blocks' AND b.status != 'closed'
             LIMIT 1`
          )
          .get(spaceId, id);
        if (blocker) {
          throw new ToolError(
            `Cannot close ${id}: blocked by open issue ${blocker.id}.`,
            409
          );
        }
      }
      const at = isoNow();
      db.prepare(
        `UPDATE issues
         SET status = 'closed', close_reason = ?, lease_expires_at = NULL,
             closed_at = ?, updated_at = ?, revision = revision + 1
         WHERE space_id = ? AND id = ?`
      ).run(opts.reason ?? '', at, at, spaceId, id);
      const fresh = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!fresh) throw new ToolError(`Issue not found: ${id}`, 404);
      return hydrateIssue(fresh);
    });

    recordEvent({
      type:
        closed.issue_type === 'gate' && closed.await_type === 'human'
          ? 'gate.resolved'
          : 'issue.closed',
      space: spaceId,
      id: closed.id,
      actor,
      at: closed.updated_at,
      status: closed.status,
      labels: closed.labels
    });
    return closed;
  }

  /**
   * @param {string} spaceId
   * @param {string} id
   * @param {string} actor
   */
  function reopenIssue(spaceId, id, actor) {
    requireSpace(spaceId);
    const reopened = tx(() => {
      const row = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!row) throw new ToolError(`Issue not found: ${id}`, 404);
      const at = isoNow();
      db.prepare(
        `UPDATE issues
         SET status = 'open', assignee = NULL, lease_expires_at = NULL,
             closed_at = NULL, close_reason = NULL,
             updated_at = ?, revision = revision + 1
         WHERE space_id = ? AND id = ?`
      ).run(at, spaceId, id);
      const fresh = db
        .prepare('SELECT * FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!fresh) throw new ToolError(`Issue not found: ${id}`, 404);
      return hydrateIssue(fresh);
    });

    recordEvent({
      type: 'issue.reopened',
      space: spaceId,
      id: reopened.id,
      actor,
      at: reopened.updated_at,
      status: reopened.status,
      labels: reopened.labels
    });
    return reopened;
  }

  /**
   * @param {string} spaceId
   * @param {string} id
   * @param {string} author
   * @param {string} text
   */
  function addComment(spaceId, id, author, text) {
    requireSpace(spaceId);
    return tx(() => {
      const row = db
        .prepare('SELECT id FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, id);
      if (!row) throw new ToolError(`Issue not found: ${id}`, 404);
      const at = isoNow();
      const info = db
        .prepare(
          'INSERT INTO comments (space_id, issue_id, author, text, created_at) VALUES (?, ?, ?, ?, ?)'
        )
        .run(spaceId, id, author, text, at);
      db.prepare(
        'UPDATE issues SET updated_at = ? WHERE space_id = ? AND id = ?'
      ).run(at, spaceId, id);
      return {
        id: Number(info.lastInsertRowid),
        issue_id: id,
        author,
        text,
        created_at: at
      };
    });
  }

  /**
   * @param {string} spaceId
   * @param {string} issueId
   * @param {string} dependsOnId
   * @param {string} [type]
   */
  function addDependency(spaceId, issueId, dependsOnId, type = 'blocks') {
    requireSpace(spaceId);
    return tx(() => {
      const a = db
        .prepare('SELECT id FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, issueId);
      const b = db
        .prepare('SELECT id FROM issues WHERE space_id = ? AND id = ?')
        .get(spaceId, dependsOnId);
      if (!a || !b) {
        throw new ToolError('Both issues must exist in the same space.', 404);
      }
      if (type === 'blocks' && createsCycle(spaceId, issueId, dependsOnId)) {
        throw new ToolError(
          `Dependency cycle detected between ${issueId} and ${dependsOnId}`,
          400
        );
      }
      const at = isoNow();
      db.prepare(
        'INSERT OR IGNORE INTO dependencies (space_id, issue_id, depends_on_id, type, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(spaceId, issueId, dependsOnId, type, at);
      return { issue_id: issueId, depends_on_id: dependsOnId, type };
    });
  }

  /**
   * @param {string} spaceId
   * @param {string} issueId
   * @param {string} dependsOnId
   * @param {string} [type]
   */
  function removeDependency(spaceId, issueId, dependsOnId, type) {
    requireSpace(spaceId);
    if (type) {
      db.prepare(
        'DELETE FROM dependencies WHERE space_id = ? AND issue_id = ? AND depends_on_id = ? AND type = ?'
      ).run(spaceId, issueId, dependsOnId, type);
    } else {
      db.prepare(
        'DELETE FROM dependencies WHERE space_id = ? AND issue_id = ? AND depends_on_id = ?'
      ).run(spaceId, issueId, dependsOnId);
    }
    return { removed: true };
  }

  /**
   * @param {string} spaceId
   * @param {string} key
   * @param {string} value
   * @param {string} author
   */
  function rememberMemory(spaceId, key, value, author) {
    const space = requireSpace(spaceId);
    const reason = refusal(
      space.policy,
      'memories.remember',
      { key },
      machineOf(author)
    );
    if (reason) throw new ToolError(reason, 400);
    const at = isoNow();
    const attributed = `**Hub author:** ${author}\n\n${value}`;
    db.prepare(
      `INSERT INTO memories (space_id, key, value, author, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(space_id, key) DO UPDATE SET value = excluded.value, author = excluded.author, updated_at = excluded.updated_at`
    ).run(spaceId, key, attributed, author, at);
    return { key, value: attributed, author, updated_at: at };
  }

  /** @param {string} spaceId */
  function listMemories(spaceId) {
    requireSpace(spaceId);
    return db
      .prepare(
        'SELECT key, value, author, updated_at FROM memories WHERE space_id = ? ORDER BY key ASC'
      )
      .all(spaceId)
      .map((row) => ({
        key: String(row.key),
        value: String(row.value),
        author: String(row.author),
        updated_at: String(row.updated_at)
      }));
  }

  /** @param {string} spaceId */
  function stats(spaceId) {
    requireSpace(spaceId);
    const counts = db
      .prepare(
        'SELECT status, COUNT(*) AS count FROM issues WHERE space_id = ? GROUP BY status'
      )
      .all(spaceId);
    /** @type {Record<string, number>} */
    const byStatus = { open: 0, in_progress: 0, blocked: 0, closed: 0 };
    let total = 0;
    for (const row of counts) {
      const c = Number(row.count);
      byStatus[String(row.status)] = c;
      total += c;
    }
    return {
      space: spaceId,
      total,
      ...byStatus,
      ready: readyIssues(spaceId, { limit: 1000 }).items.length
    };
  }

  /**
   * @param {string} spaceId
   * @param {number} [sinceSeq]
   * @param {number} [limit]
   */
  function listEvents(spaceId, sinceSeq = 0, limit = 100) {
    requireSpace(spaceId);
    return db
      .prepare(
        'SELECT seq, type, issue_id, actor, payload_json, created_at FROM events WHERE space_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
      )
      .all(spaceId, sinceSeq, Math.min(limit, 500))
      .map((row) => ({
        seq: Number(row.seq),
        type: String(row.type),
        id: String(row.issue_id),
        actor: String(row.actor),
        payload: JSON.parse(String(row.payload_json)),
        created_at: String(row.created_at)
      }));
  }

  // ---- Migration: Beads JSON import/export ----

  /** @param {string} spaceId */
  function exportSpace(spaceId) {
    const space = requireSpace(spaceId);
    const issues = db
      .prepare(
        'SELECT * FROM issues WHERE space_id = ? ORDER BY created_at ASC'
      )
      .all(spaceId)
      .map((row) =>
        hydrateIssue(row, {
          includeComments: true,
          includeDependencies: true
        })
      );
    return {
      version: 1,
      space: {
        id: space.id,
        prefix: space.prefix,
        tools: space.tools,
        policy: space.policy
      },
      issues,
      memories: listMemories(spaceId)
    };
  }

  /**
   * Import issues (from `exportSpace` or `bd export` JSON array) into `spaceId`.
   *
   * @param {string} spaceId
   * @param {Array<Record<string, unknown>>} items
   * @param {string} [actor]
   */
  function importIssues(spaceId, items, actor = 'import') {
    requireSpace(spaceId);
    let imported = 0;
    tx(() => {
      for (const item of items) {
        const id = String(item.id ?? makeIssueId(spaceId));
        const at = String(item.created_at ?? isoNow());
        const updatedAt = String(item.updated_at ?? at);
        const status = String(item.status ?? 'open');
        // Update in place: a delete-and-insert would cascade away other
        // issues' dependencies on this one.
        db.prepare(
          `INSERT INTO issues (
            space_id, id, title, description, notes, acceptance_criteria,
            status, issue_type, await_type, priority, assignee, owner,
            lease_expires_at, revision, external_ref, metadata_json,
            close_reason, created_at, updated_at, closed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(space_id, id) DO UPDATE SET
            title = excluded.title,
            description = excluded.description,
            notes = excluded.notes,
            acceptance_criteria = excluded.acceptance_criteria,
            status = excluded.status,
            issue_type = excluded.issue_type,
            await_type = excluded.await_type,
            priority = excluded.priority,
            assignee = excluded.assignee,
            owner = excluded.owner,
            lease_expires_at = NULL,
            revision = issues.revision + 1,
            external_ref = excluded.external_ref,
            metadata_json = excluded.metadata_json,
            close_reason = excluded.close_reason,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            closed_at = excluded.closed_at`
        ).run(
          spaceId,
          id,
          String(item.title ?? '(untitled)'),
          String(item.description ?? ''),
          String(item.notes ?? ''),
          String(item.acceptance_criteria ?? ''),
          status,
          String(item.issue_type ?? 'task'),
          item.await_type ? String(item.await_type) : null,
          typeof item.priority === 'number' ? item.priority : 2,
          item.assignee ? String(item.assignee) : null,
          String(item.owner ?? actor),
          item.external_ref ? String(item.external_ref) : null,
          item.metadata ? JSON.stringify(item.metadata) : null,
          item.close_reason ? String(item.close_reason) : null,
          at,
          updatedAt,
          item.closed_at
            ? String(item.closed_at)
            : status === 'closed'
              ? updatedAt
              : null
        );
        if (Array.isArray(item.labels)) {
          addLabelsInternal(spaceId, id, item.labels.map(String));
        }
        if (Array.isArray(item.comments)) {
          const commentStmt = db.prepare(
            'INSERT INTO comments (space_id, issue_id, author, text, created_at) VALUES (?, ?, ?, ?, ?)'
          );
          for (const c of item.comments) {
            if (!c || typeof c !== 'object') continue;
            const entry = /** @type {Record<string, unknown>} */ (c);
            commentStmt.run(
              spaceId,
              id,
              String(entry.author ?? actor),
              String(entry.text ?? ''),
              String(entry.created_at ?? at)
            );
          }
        }
        imported += 1;
      }
      // Second pass for dependencies so forward references resolve cleanly.
      const depStmt = db.prepare(
        'INSERT OR IGNORE INTO dependencies (space_id, issue_id, depends_on_id, type, created_at) VALUES (?, ?, ?, ?, ?)'
      );
      for (const item of items) {
        const id = String(item.id ?? '');
        if (!id || !Array.isArray(item.dependencies)) continue;
        for (const rawDep of item.dependencies) {
          if (!rawDep || typeof rawDep !== 'object') continue;
          const dep = /** @type {Record<string, unknown>} */ (rawDep);
          const target = String(dep.id ?? dep.depends_on_id ?? '');
          if (!target) continue;
          depStmt.run(
            spaceId,
            id,
            target,
            String(dep.dependency_type ?? dep.type ?? 'blocks'),
            isoNow()
          );
        }
      }
    });
    return { imported };
  }

  // ---- Identities & Consolidated Config ----

  /**
   * @param {Object} input
   * @param {string} input.actor
   * @param {string} input.tokenSha256
   * @param {string[]} [input.tools]
   * @param {Record<string, string[]>} [input.grants]
   */
  function upsertIdentity({
    actor,
    tokenSha256,
    tools = workTools,
    grants = {}
  }) {
    const at = isoNow();
    db.prepare(
      `INSERT INTO identities (actor, token_sha256, previous_sha256, tools_json, grants_json, created_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT(actor) DO UPDATE SET
         previous_sha256 = CASE
           WHEN identities.revoked_at IS NOT NULL THEN NULL
           WHEN identities.token_sha256 != excluded.token_sha256 THEN identities.token_sha256
           ELSE identities.previous_sha256 END,
         token_sha256 = excluded.token_sha256,
         tools_json = excluded.tools_json,
         grants_json = excluded.grants_json,
         revoked_at = NULL`
    ).run(
      actor,
      tokenSha256.toLowerCase(),
      null,
      JSON.stringify(tools),
      JSON.stringify(grants),
      at
    );
  }

  /**
   * O(1) indexed token authentication against SQLite with constant-time check.
   *
   * @param {string | undefined} token
   * @param {boolean} [allowPrevious]
   * @returns {IdentityRecord | undefined}
   */
  function authenticateToken(token, allowPrevious = true) {
    if (!token || token.length < 32) return undefined;
    const digest = createHash('sha256').update(token).digest();
    const hex = digest.toString('hex');
    const row =
      db
        .prepare(
          'SELECT * FROM identities WHERE token_sha256 = ? AND revoked_at IS NULL'
        )
        .get(hex) ??
      (allowPrevious
        ? db
            .prepare(
              'SELECT * FROM identities WHERE previous_sha256 = ? AND revoked_at IS NULL'
            )
            .get(hex)
        : undefined);
    if (!row) return undefined;
    const matchedHex =
      String(row.token_sha256) === hex
        ? String(row.token_sha256)
        : String(row.previous_sha256 ?? '');
    if (
      matchedHex.length !== 64 ||
      !timingSafeEqual(Buffer.from(matchedHex, 'hex'), digest)
    ) {
      return undefined;
    }
    return {
      actor: String(row.actor),
      tools: JSON.parse(String(row.tools_json)),
      grants: JSON.parse(String(row.grants_json)),
      created_at: String(row.created_at)
    };
  }

  function listIdentities() {
    return db
      .prepare(
        'SELECT actor, tools_json, grants_json, created_at FROM identities WHERE revoked_at IS NULL ORDER BY actor ASC'
      )
      .all()
      .map((row) => ({
        actor: String(row.actor),
        tools: JSON.parse(String(row.tools_json)),
        grants: JSON.parse(String(row.grants_json)),
        created_at: String(row.created_at)
      }));
  }

  /** @param {string} actor */
  function revokeIdentity(actor) {
    const info = db
      .prepare(
        'UPDATE identities SET revoked_at = ?, previous_sha256 = NULL WHERE actor = ?'
      )
      .run(isoNow(), actor);
    return info.changes > 0;
  }

  /**
   * @param {string} actor
   * @param {string} spaceId
   * @param {string[]} tools
   */
  function grantSpace(actor, spaceId, tools) {
    requireSpace(spaceId);
    const row = db
      .prepare(
        'SELECT grants_json FROM identities WHERE actor = ? AND revoked_at IS NULL'
      )
      .get(actor);
    if (!row) throw new ToolError(`Unknown identity: ${actor}`, 404);
    const grants = JSON.parse(String(row.grants_json));
    if (tools.length) grants[spaceId] = tools;
    else delete grants[spaceId];
    db.prepare('UPDATE identities SET grants_json = ? WHERE actor = ?').run(
      JSON.stringify(grants),
      actor
    );
    return grants;
  }

  /**
   * @param {string} key
   * @returns {unknown}
   */
  function getConfig(key) {
    const row = db
      .prepare('SELECT value_json FROM config WHERE key = ?')
      .get(key);
    return row ? JSON.parse(String(row.value_json)) : undefined;
  }

  /**
   * @param {string} key
   * @param {unknown} value
   */
  function setConfig(key, value) {
    db.prepare(
      `INSERT INTO config (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    ).run(key, JSON.stringify(value), isoNow());
  }

  function listConfig() {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const row of db
      .prepare('SELECT key, value_json FROM config ORDER BY key ASC')
      .all()) {
      out[String(row.key)] = JSON.parse(String(row.value_json));
    }
    return out;
  }

  /**
   * Bootstrap spaces, write policy, and notification channels from a single
   * `dibs.toml` document.
   *
   * @param {string} tomlText
   */
  function applyToml(tomlText) {
    const parsed = parseSimpleToml(tomlText);
    if (parsed.policy && typeof parsed.policy === 'object') {
      updateSpacePolicy('work', /** @type {Partial<Policy>} */ (parsed.policy));
    }
    if (parsed.channels && typeof parsed.channels === 'object') {
      setConfig('channels', parsed.channels);
    }
    if (parsed.hub && typeof parsed.hub === 'object') {
      setConfig('hub', parsed.hub);
    }
    if (parsed.spaces && typeof parsed.spaces === 'object') {
      for (const [id, rawSpace] of Object.entries(
        /** @type {Record<string, unknown>} */ (parsed.spaces)
      )) {
        if (!rawSpace || typeof rawSpace !== 'object') continue;
        const spec = /** @type {Record<string, unknown>} */ (rawSpace);
        const tools = Array.isArray(spec.tools)
          ? spec.tools.map(String)
          : workTools;
        const existing = db
          .prepare('SELECT id FROM spaces WHERE id = ?')
          .get(id);
        if (!existing) {
          createSpace({
            id,
            prefix: typeof spec.prefix === 'string' ? spec.prefix : id,
            tools
          });
        }
      }
    }
  }

  return {
    db,
    close: () => db.close(),
    createSpace,
    listSpaces,
    getSpace: requireSpace,
    deleteSpace,
    updateSpacePolicy,
    createIssue,
    getIssue,
    listIssues,
    readyIssues,
    updateIssue,
    claimIssue,
    claimNext,
    heartbeatIssue,
    releaseIssue,
    reclaimExpired,
    closeIssue,
    reopenIssue,
    addComment,
    addDependency,
    removeDependency,
    rememberMemory,
    listMemories,
    stats,
    listEvents,
    exportSpace,
    importIssues,
    upsertIdentity,
    authenticateToken,
    listIdentities,
    revokeIdentity,
    grantSpace,
    getConfig,
    setConfig,
    listConfig,
    applyToml
  };
}

/** @typedef {ReturnType<typeof openStore>} DibsStore */
