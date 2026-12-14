import assert from 'node:assert/strict';
import { test } from 'node:test';
import { administration } from './admin.js';

/** @param {Parameters<typeof administration>[5]} gates */
async function page(gates) {
  let body = '';
  const res = {
    locals: {},
    type() {
      return this;
    },
    send(/** @type {string} */ value) {
      body = value;
    }
  };
  await administration(
    '/nonexistent',
    {},
    /** @type {any} */ ({ panel: async () => '' }),
    () => [],
    () => false,
    gates
  ).handle(/** @type {any} */ ({ method: 'GET' }), /** @type {any} */ (res));
  return body;
}

test('the admin page shows what is waiting on the owner, escaped', async () => {
  const shown = await page(async () => [
    { id: 'hub-a', description: 'Reason: decision: <b>?' }
  ]);
  assert.match(shown, /Waiting on you.*hub-a.*decision: &lt;b&gt;\?/s);
  assert.match(await page(async () => []), /Nothing waiting/);
  assert.match(
    await page(() => Promise.reject(new Error('down'))),
    /Could not read gates/
  );
});
