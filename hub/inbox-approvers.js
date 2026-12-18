/**
 * GitHub logins are case insensitive. Only the operator's list grants access.
 *
 * @param {string} fallback - Legacy assignee or repository owner.
 * @param {string} [configured] - Comma-separated individual logins.
 */
export function inboxApprovers(fallback, configured) {
  const names = configured === undefined ? [fallback] : configured.split(',');
  const logins = new Map();
  for (const name of names) {
    const login = name.trim();
    if (!/^[a-z0-9][a-z0-9-]*$/i.test(login))
      throw new Error('Inbox approvers must be individual GitHub logins');
    logins.set(login.toLowerCase(), login);
  }
  if (logins.size > 10)
    throw new Error('GitHub issues allow at most 10 inbox approvers');
  return {
    assignees: [...logins.values()],
    /** @param {string} [login] */
    allows: (login) => login !== undefined && logins.has(login.toLowerCase())
  };
}
