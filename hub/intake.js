/**
 * What a new issue must carry so the next reader, usually an agent with no
 * memory, can finish it and prove it finished. One owner for every create
 * path: the native CLI gateway and the MCP create tool.
 *
 * Principle: verify outcomes, not intentions
 * (https://github.com/Quisharoo/how-i-engineer). Existing issues are untouched.
 */

/** @param {unknown} value */
const blank = (value) => typeof value !== 'string' || value.trim() === '';

/**
 * @param {Record<string, unknown>} issue A create envelope as core receives it.
 * @returns {string | undefined} The fix to name, or undefined when acceptable.
 */
export function intakeProblem(issue) {
  if (blank(issue.acceptance_criteria))
    return "Add a done-when: --acceptance '<observable outcome and what confirms it>', e.g. 'Apple build reaches IN_BETA_TESTING'. An agent needs it to finish and verify the work.";
  const priority = Number(issue.priority ?? 2);
  if (priority <= 1 && blank(issue.external_ref))
    return "P0/P1 means users are hit now. Add evidence: --external-ref '<sentry:…|user-report:…|replay case|run URL>', or use -p 2.";
  if (
    issue.issue_type === 'bug' &&
    blank(issue.external_ref) &&
    blank(issue.description)
  )
    return "Add evidence for the bug: --external-ref '<source>' or -d '<steps to reproduce>'.";
}

export class IntakeError extends Error {}

/**
 * Check every create envelope in a CLI request body.
 * @param {string} operation
 * @param {Record<string, unknown>} body
 */
export function checkIntake(operation, body) {
  /** @type {unknown[]} */
  const creates =
    operation === 'issues.create'
      ? [body]
      : operation === 'issues.batchCreate' && Array.isArray(body.items)
        ? body.items
        : operation === 'issues.batchApply' && Array.isArray(body.items)
          ? body.items.flatMap((item) =>
              item && typeof item === 'object' && 'create' in item
                ? [item.create]
                : []
            )
          : [];
  for (const issue of creates) {
    const problem = intakeProblem(
      issue && typeof issue === 'object'
        ? /** @type {Record<string, unknown>} */ (issue)
        : {}
    );
    if (problem) throw new IntakeError(problem);
  }
}
