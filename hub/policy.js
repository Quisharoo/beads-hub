import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const POLICY = z.strictObject({
  require_acceptance: z.boolean().default(false)
});

/** @typedef {z.output<typeof POLICY>} Policy */

/**
 * Read the operator's write policy. A missing file means no rules, so a hub
 * stays generic until its operator opts in. The file is read per write, so a
 * change applies without a restart.
 *
 * @param {string} file
 * @returns {Promise<Policy>}
 */
export async function loadPolicy(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT')
      return POLICY.parse({});
    throw error;
  }
  return POLICY.parse(JSON.parse(text));
}

/** @param {unknown} value */
const record = (value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : undefined;

/**
 * The issue bodies a write creates, for each core create envelope.
 *
 * @param {string} operation
 * @param {unknown} body
 * @returns {Record<string, unknown>[]}
 */
function createdIssues(operation, body) {
  const input = record(body);
  if (!input) return [];
  if (operation === 'issues.create') return [input];
  const items = Array.isArray(input.items) ? input.items : [];
  if (operation === 'issues.batchCreate')
    return items.map(record).filter((item) => item !== undefined);
  if (operation === 'issues.batchApply')
    return items
      .map((item) => record(record(item)?.create))
      .filter((item) => item !== undefined);
  return [];
}

/**
 * Explain why a write breaks the policy, or return undefined when it may pass.
 * The message names the fix.
 *
 * @param {Policy} policy
 * @param {string} operation
 * @param {unknown} body
 * @returns {string | undefined}
 */
export function refusal(policy, operation, body) {
  if (!policy.require_acceptance) return undefined;
  const missing = createdIssues(operation, body).filter(
    (issue) =>
      // A gate is a wait condition, not work: closing it is its done-when.
      issue.issue_type !== 'gate' &&
      // An event records a change that already happened (bd set-state).
      issue.issue_type !== 'event' &&
      issue.await_type === undefined &&
      (typeof issue.acceptance_criteria !== 'string' ||
        !issue.acceptance_criteria.trim())
  );
  if (!missing.length) return undefined;
  return (
    'This hub requires acceptance criteria on every new issue. Add a done-when: ' +
    'bdh create ... --acceptance "<done when>", or acceptance_criteria in the request.'
  );
}
