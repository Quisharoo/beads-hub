// A PR's title, body and commit messages are published as soon as they are
// pushed, so they meet the same rules as tracked files (hub-8cucd).
// In CI: node scripts/scan-published.js, with GITHUB_EVENT_PATH set by a
// pull_request event and the PR's commits fetched.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { FIX, violation } from './secret-rules.js';

/**
 * @param {Array<{where: string, text: string | null | undefined}>} parts
 * @returns {Array<{where: string, line: number, rule: string}>}
 */
export function scanPublished(parts) {
  return parts.flatMap(({ where, text }) =>
    (text ?? '').split('\n').flatMap((line, index) => {
      const rule = violation(line);
      return rule ? [{ where, line: index + 1, rule }] : [];
    })
  );
}

/**
 * @param {string} base
 * @param {string} head
 * @returns {Array<{where: string, text: string}>}
 */
export function commitMessages(base, head) {
  const log = execFileSync(
    'git',
    ['log', '--format=%H%x00%B%x1e', `${base}..${head}`],
    { encoding: 'utf8' }
  );
  return log
    .split('\x1e')
    .map((entry) => entry.replace(/^\n/, ''))
    .filter(Boolean)
    .map((entry) => {
      const [sha, text] = entry.split('\0');
      return { where: `commit ${sha.slice(0, 12)}`, text };
    });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const event = JSON.parse(
    readFileSync(/** @type {string} */ (process.env.GITHUB_EVENT_PATH), 'utf8')
  );
  const pr = event.pull_request;
  if (!pr) {
    console.log('Not a pull request; nothing published to scan.');
  } else {
    const found = scanPublished([
      { where: 'PR title', text: pr.title },
      { where: 'PR body', text: pr.body },
      ...commitMessages(pr.base.sha, pr.head.sha)
    ]);
    for (const { where, line, rule } of found) {
      console.error(`::error::${where}, line ${line}: ${rule}`);
    }
    if (found.length) {
      console.error(
        `${FIX} Then edit the PR text, or reword the commit and force-push.`
      );
      process.exitCode = 1;
    } else {
      console.log('Published PR text scan passed.');
    }
  }
}
