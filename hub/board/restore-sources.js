import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const app_dir = process.argv[2];
// The integrity-locked npm package embeds the original frontend in its map.
const { sources, sourcesContent } = JSON.parse(
  readFileSync(join(app_dir, 'main.bundle.js.map'), 'utf8')
);
for (const [index, source] of sources.entries()) {
  if (source.startsWith('../node_modules/')) {
    continue;
  }
  if (
    !/^(?:[\w-]+\/)*[\w-]+\.js$/.test(source) ||
    typeof sourcesContent[index] !== 'string'
  ) {
    throw new Error('Unexpected source in the upstream board source map');
  }
  const destination = join(app_dir, source);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, sourcesContent[index]);
}
