import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { FIX, violation } from './secret-rules.js';

const PRIVATE_CONFIG =
  /(?:^|\/)(?:deploy\.env|hub\.env|core-tokens|cli\.json|gateway-token|github-client-secret|oauth-signing-key|[^/]+\.(?:token|secret))$/;

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  encoding: 'utf8'
}).trim();
const paths = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { cwd: root, encoding: 'utf8' }
)
  .split('\0')
  .filter(Boolean);
process.chdir(root);

let violations = 0;
for (const path of new Set(paths)) {
  if (PRIVATE_CONFIG.test(path)) {
    console.error(`${path}: private configuration file`);
    violations++;
    continue;
  }
  let content;
  try {
    content = readFileSync(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      continue;
    }
    throw error;
  }
  if (content.includes(0)) {
    continue;
  }

  const lines = content.toString('utf8').split('\n');
  for (const [index, line] of lines.entries()) {
    const rule = violation(line);
    if (rule) {
      console.error(`${path}:${index + 1}: ${rule}`);
      violations++;
    }
  }
}
if (violations) {
  console.error(FIX);
  process.exitCode = 1;
} else {
  console.log('Secret and host identifier scan passed.');
}
