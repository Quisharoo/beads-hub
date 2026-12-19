import { z } from 'zod';

const line = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\r\n]+$/);
// A bead ID's hash has a digit or a .N child; words like hub-only do not.
// An all-letter ID can slip into a headline, which is cosmetic; refusing an
// ordinary word blocks the gate.
const beadId = /\b[a-z]+-(?=[\da-z]*\d|[\da-z]+\.\d)[\da-z]+(?:\.\d+)*\b/i;
const headline = line.max(120).superRefine((s, ctx) => {
  const hit =
    [beadId, /https?:\/\/\S+/i].map((re) => re.exec(s)?.[0]).find(Boolean) ??
    (/[.!?]\s/.test(s) && 'a second sentence');
  if (hit)
    ctx.addIssue({
      code: 'custom',
      message: `Use one plain sentence. Put links and bead IDs in details (found ${hit}).`
    });
});
const steps = z.array(line).min(1);
const details = z.array(line).optional();
const option = z.strictObject({
  label: line,
  outcome: line,
  recommended: z.boolean().default(false),
  // Picking this option settles the waiting work: the hub closes it with the
  // decision link instead of dispatching an agent to re-derive the answer.
  close: z.enum(['superseded', 'wont_do']).optional()
});
const ownerChoice =
  'Decide ordering, sequencing and which fix comes first yourself. File a task for the parts only the owner can do.';
const decision = z.strictObject({
  kind: z.literal('decision'),
  authority: z.enum(
    ['taste', 'voice', 'money', 'irreversible_risk', 'permission'],
    { error: ownerChoice }
  ),
  question: headline,
  why: line.refine(
    (s) => s.split(/[.!?]\s+/).length <= 2,
    'Explain the consequence in one or two sentences.'
  ),
  you_do: z.union([z.literal('nothing, just decide'), steps]),
  options: z
    .array(option)
    .min(2)
    .refine(
      (choices) => choices.filter((c) => c.recommended).length === 1,
      'Mark exactly one option recommended.'
    )
    .refine(
      (choices) =>
        new Set(choices.map((c) => c.label.toLowerCase())).size ===
        choices.length,
      'Give each option a different label.'
    ),
  details
});
const task = z.strictObject({
  kind: z.literal('task'),
  what: headline,
  when_where: line,
  steps,
  done_when: line,
  details
});
const gate = z.discriminatedUnion('kind', [decision, task]);

/** @param {unknown} description */
export function parseGate(description) {
  const text = typeof description === 'string' ? description.trim() : '';
  const marker = '\n\nReason: ';
  const index = text.indexOf(marker);
  let value;
  try {
    value = JSON.parse(index < 0 ? text : text.slice(index + marker.length));
  } catch {
    return {
      error:
        'Pass --reason JSON with kind "decision" or "task". See dibs conventions.'
    };
  }
  const parsed = gate.safeParse(value);
  if (!parsed.success)
    return {
      error: parsed.error.issues
        .map((i) => i.path.join('.') + ' ' + i.message)
        .join('. ')
    };
  const target = text
    .slice(0, index)
    .match(/^Ad-hoc gate blocking ([\w.-]+)$/)?.[1];
  if (index >= 0 && target)
    parsed.data.details = [
      ...(parsed.data.details ?? []),
      `Waiting work: \`${target}\``
    ];
  return { data: parsed.data };
}

/** @param {string[]} items */
const numbered = (items) =>
  items.map((item, i) => `${i + 1}. ${item}`).join('\n');

/**
 * @param {string} id
 * @param {z.output<typeof gate>} ask
 */
export function renderGate(id, ask) {
  const footer = [
    '### Details',
    ...(ask.details ?? []),
    `Beads gate: \`${id}\``
  ];
  if (ask.kind === 'task') {
    return {
      title: ask.what,
      body: [
        ask.what,
        `**When and where**  \n${ask.when_where}`,
        numbered(ask.steps),
        `**Done when**  \n${ask.done_when}`,
        '**Close when done.** Closing tells us you finished. An agent will check the result in the system.',
        ...footer
      ].join('\n\n'),
      answer: `Owner reports done. Verify in the system before completing the work: ${ask.done_when}`
    };
  }
  const choice = ask.options.find((c) => c.recommended);
  if (!choice) throw new Error('Missing recommended option');
  return {
    title: ask.question,
    body: [
      ask.question,
      `**Why**  \n${ask.why}`,
      '**Your part**  \n' +
        (typeof ask.you_do === 'string'
          ? 'Just decide.'
          : numbered(ask.you_do)),
      '### Options',
      ...ask.options.map(
        (c) =>
          `- **${c.label}${c.recommended ? ' (recommended)' : ''}** — ${c.outcome}`
      ),
      `**Close without commenting to choose “${choice.label}”.** To choose differently, comment with your choice, then close.`,
      ...footer
    ].join('\n\n'),
    answer: `Accepted the recommendation: ${choice.label}. ${choice.outcome}`
  };
}
