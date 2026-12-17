import { existsSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

// `npm run setup` installs both trees. Without them `npm run all` fails deep
// in lint with "eslint: command not found", which names no fix.
const TREES = ['.', 'hub'];

/**
 * @param {string} root
 * @returns {string[]} Dependency trees that `npm run setup` has not installed.
 */
export function missingTrees(root) {
  return TREES.filter(
    (tree) =>
      !existsSync(join(root, tree, 'node_modules', '.package-lock.json'))
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const missing = missingTrees(process.cwd());
  if (missing.length > 0) {
    console.error(
      `Dependencies missing in ${missing.join(', ')}. Run npm run setup first.`
    );
    process.exit(1);
  }
}
