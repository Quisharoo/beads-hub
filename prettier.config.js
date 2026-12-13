/**
 * @import { Config } from 'prettier'
 */

/** @type {Config} */
export default {
  singleQuote: true,
  trailingComma: 'none',
  proseWrap: 'always',
  plugins: ['@trivago/prettier-plugin-sort-imports'],
  importOrder: ['^@(.*)$', '<THIRD_PARTY_MODULES>', '^[./]'],
  importOrderSortSpecifiers: true,
  overrides: [
    // The README summary must stay on one line: check-repo.mjs copies it to
    // the GitHub description.
    { files: 'README.md', options: { proseWrap: 'preserve' } }
  ]
};
