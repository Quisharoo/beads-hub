import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { styleHash } from './page.js';

/** @param {string} text */
const sha = (text) => createHash('sha256').update(text).digest('base64');

/**
 * Checks a served page against its Content-Security-Policy: one stylesheet,
 * the shared one, allowed by hash; every script allowed by its own hash; no
 * style attributes or inline handlers, which a hash policy would block.
 *
 * @param {string} body
 * @param {string} csp
 * @returns {string[]} The hashes of the page's scripts.
 */
export function assertInlineAllowed(body, csp) {
  const styles = [...body.matchAll(/<style>([^<]*)<\/style>/g)].map(
    (m) => m[1]
  );
  assert.equal(styles.length, 1, 'each page has exactly one stylesheet');
  assert.equal(sha(styles[0]), styleHash);
  assert.ok(csp.includes(`style-src 'sha256-${styleHash}';`), csp);
  assert.doesNotMatch(body, /\sstyle=/, 'no style attributes');
  assert.doesNotMatch(body, /\son[a-z]+=/i, 'no inline event handlers');
  assert.doesNotMatch(body, /<link|<img|<iframe|https?:\/\/[^"]*\.css/);
  const scripts = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) =>
    sha(m[1])
  );
  for (const hash of scripts)
    assert.ok(csp.includes(`'sha256-${hash}'`), 'script allowed by hash');
  assert.equal(
    (body.match(/<script/g) ?? []).length,
    scripts.length,
    'no script tag with attributes or a source'
  );
  return scripts;
}
