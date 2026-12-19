import { z } from 'zod';

/**
 * The built-in board space beside `work`. It is `household` unless the
 * operator names it with BEADS_HOME_SPACE, so another owner's board needs no
 * code change. Every file, route and database name derives from it. The
 * default keeps today's names, so existing installs and deploy.sh see no
 * difference.
 */
export const homeSpace = z
  .string()
  .regex(/^[a-z][a-z0-9]{1,19}$/)
  .parse(process.env.BEADS_HOME_SPACE ?? 'household');
