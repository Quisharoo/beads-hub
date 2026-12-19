import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { cliTools } from './cli.js';

/** @param {string} path */
function read(path) {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    (stat.mode & 0o777) !== 0o600 ||
    stat.uid !== process.getuid?.()
  )
    throw new Error(`Expected an owned 0600 regular file at ${path}`);
  return readFileSync(path, 'utf8');
}

/**
 * @param {string} path
 * @param {string} value
 */
function save(path, value) {
  const stage = path + '.' + randomBytes(8).toString('hex');
  writeFileSync(stage, value, { flag: 'wx', mode: 0o600 });
  renameSync(stage, path);
}

/** @param {string} path */
function token(path) {
  if (!existsSync(path)) save(path, randomBytes(32).toString('hex'));
  const value = read(path);
  if (!/^[a-f0-9]{64}$/.test(value))
    throw new Error(`Invalid token in ${path}`);
  return value;
}

/**
 * @param {string} root
 * @param {string} machine
 * @param {string} project
 * @param {string} url
 */
export function configureClient(root, machine, project, url) {
  const config = join(root, 'config');
  const client = join(root, 'client');

  const target = join(client, '.beads/http_target.json');
  if (
    existsSync(target) &&
    JSON.parse(read(target)).expect_project_id !== project
  )
    throw new Error(
      'Project changed. Restore the original workspace before reconnecting.'
    );

  const gateway = join(config, 'gateway-token');
  const core = join(config, 'core-tokens');
  if (!existsSync(gateway) && existsSync(core))
    save(gateway, read(core).trim());
  const bearer = token(gateway);
  if (!existsSync(core)) save(core, bearer + '\n');
  if (read(core).trim() !== bearer)
    throw new Error('Core and gateway tokens disagree');

  const registry = join(config, 'cli.json');
  const file = join(client, 'token');
  if (existsSync(target) && !existsSync(registry))
    throw new Error('Restore the missing client registry to preserve grants');
  if (existsSync(registry) && !existsSync(file))
    throw new Error('Restore the missing client token');
  const sha256 = createHash('sha256').update(token(file)).digest('hex');
  // Never widen an existing grant or silently replace a revoked credential.
  if (!existsSync(registry))
    save(registry, JSON.stringify({ [machine]: { sha256, tools: cliTools } }));
  if (JSON.parse(read(registry))[machine]?.sha256 !== sha256)
    throw new Error('Client credential does not match the registered machine');

  save(
    join(client, '.beads/metadata.json'),
    JSON.stringify({ database: 'beads.db', backend: 'http' })
  );
  save(target, JSON.stringify({ url, expect_project_id: project, api: 'v0' }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [root, machine, project, url] = process.argv.slice(2);
  configureClient(root, machine, project, url);
}
