// The one definition of what must not be published from this repo: tracked
// files (scan-secrets.js) and PR text and commit messages (scan-published.js)
// are both checked against it. Machine nicknames are allowed (hub-8cucd).
import { isIPv4 } from 'node:net';

/** @type {Array<[string, RegExp]>} */
const RULES = [
  ['tailnet DNS name', /\b(?:[a-z\d-]+\.)+ts\.net\b/i],
  ['GitHub owner ID', /\bBEADS_GITHUB_OWNER_ID\s*=\s*['"]?\d+/],
  ['private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    'provider token',
    /\b(?:gh[pousr]_[a-z\d]{30,}|github_pat_[a-z\d_]{22,}|xox[baprs]-[a-z\d-]{10,}|sk-(?:proj-)?[a-z\d_-]{24,})\b/i
  ],
  ['raw 32-byte secret', /^\s*[a-f\d]{64}\s*$/i],
  // A real home directory names the operator's account; write ~ or %h instead.
  ['home directory path', /(?:^|[\s"'`(=:])\/(?:home|Users)\/[a-z_][\w.-]*\//]
];

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const LOCAL_ADDRESSES = new Set(['127.0.0.1', '0.0.0.0']);
const CREDENTIAL_ASSIGNMENT =
  /^\s*(?:export\s+)?(?:[A-Z\d_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|SIGNING_KEY|CLIENT_ID))\s*=\s*['"]?([^'"\s#]+)/;
const PLACEHOLDER = /^(?:REPLACE[_-]|YOUR[_-]|<|\$)/i;

/** Where a flagged value belongs, for every failure message. */
export const FIX =
  'Addresses, credentials and account paths stay in operator-owned configuration (AGENTS.md); write a placeholder, ~, or a nickname such as "the hub" instead.';

/**
 * @param {string} line
 * @returns {string | undefined} the name of the rule the line breaks
 */
export function violation(line) {
  const assignment = line.match(CREDENTIAL_ASSIGNMENT);
  return (
    RULES.find(([, pattern]) => pattern.test(line))?.[0] ??
    ([...line.matchAll(IPV4)].some(
      ([value]) => isIPv4(value) && !LOCAL_ADDRESSES.has(value)
    )
      ? 'IPv4 address'
      : undefined) ??
    (assignment && !PLACEHOLDER.test(assignment[1])
      ? 'credential assignment'
      : undefined)
  );
}
