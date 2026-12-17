import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  stat,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('dolt-root.sh', import.meta.url));
const SECURE =
  'Dolt root must not have an empty password (one owner for core credentials): run deploy.sh, which sets it from ~/.config/beads-hub/dolt-credentials';

/**
 * A hub home whose Dolt stub keeps root's password in `server-password` and
 * answers `dolt ... -u root sql` as a server would: refuse a wrong password,
 * apply ALTER USER for root.
 *
 * @param {import('node:test').TestContext} t
 * @param {string} [serverPassword]
 */
async function hub(t, serverPassword = '') {
  const home = await mkdtemp(join(tmpdir(), 'dolt-root-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  await mkdir(bin);
  await mkdir(join(home, 'services/beads-hub/bin'), { recursive: true });
  await writeFile(join(home, 'server-password'), serverPassword);
  await writeFile(
    join(home, 'services/beads-hub/bin/dolt'),
    `#!/bin/bash
printf '%s\\n' "$*" >> "$HOME/argv.log"
[[ "$*" == '--host 127.0.0.1 --port 18130 --no-tls -u root sql' ]] || exit 98
[[ \${DOLT_CLI_PASSWORD+set} == set ]] || exit 97
if [[ $DOLT_CLI_PASSWORD != "$(< "$HOME/server-password")" ]]; then
  echo "Access denied for user 'root'" >&2; exit 1
fi
while IFS= read -r line; do
  printf '%s\\n' "$line" >> "$HOME/sql.log"
  if [[ $line =~ ^ALTER\\ USER\\ IF\\ EXISTS\\ \\'root\\'@\\'localhost\\'\\ IDENTIFIED\\ BY\\ \\'([0-9a-f]+)\\'\\;$ ]]; then
    printf '%s' "\${BASH_REMATCH[1]}" > "$HOME/server-password"
  fi
done
`,
    { mode: 0o700 }
  );
  // Portable mode check, as deploy.spec.js does.
  await writeFile(
    join(bin, 'stat'),
    `#!/bin/bash\nexec "$TEST_NODE" -p '(require("node:fs").statSync(process.argv[1]).mode & 0o777).toString(8)' "$3"\n`,
    { mode: 0o700 }
  );
  const file = join(home, '.config/beads-hub/dolt-credentials');
  /**
   * @param {string} command
   * @param {string} [input]
   * @param {string[]} [args]
   */
  const run = (command, input = '', args = []) =>
    spawnSync('bash', [SCRIPT, command, ...args], {
      input,
      encoding: 'utf8',
      env: {
        HOME: home,
        PATH: bin + ':' + process.env.PATH,
        TEST_NODE: process.execPath
      }
    });
  const server = () => readFile(join(home, 'server-password'), 'utf8');
  const saved = async () =>
    /^password = ([0-9a-f]{48})$/m.exec(await readFile(file, 'utf8'))?.[1];
  const log = async (name = 'sql.log') =>
    readFile(join(home, name), 'utf8').catch(() => '');
  return { home, file, run, server, saved, log };
}

test('ensure gives an existing hub with an empty root password a saved one', async (t) => {
  const { home, file, run, server, saved } = await hub(t);

  const result = run('ensure');

  assert.equal(result.status, 0, result.stderr);
  const password = await saved();
  assert.match(password ?? '', /^[0-9a-f]{48}$/, SECURE);
  assert.equal(await server(), password, SECURE);
  assert.equal(
    ((await stat(file)).mode & 0o777).toString(8),
    '600',
    'The Dolt root credential must stay private: dolt-root.sh writes it mode 0600'
  );
  assert.match(await readFile(file, 'utf8'), /^\[127\.0\.0\.1:18130\]$/m);
  assert.equal(
    await readlink(join(home, '.config/beads/credentials')),
    file,
    'Beads must read the one Dolt root credential: dolt-root.sh links its default credentials path to it'
  );
});

test('ensure is a no-op once root has the saved password', async (t) => {
  const { run, server, saved, log } = await hub(t);
  assert.equal(run('ensure').status, 0);
  const password = await saved();
  const alters = async () => (await log()).split('ALTER').length;
  const before = await alters();

  const again = run('ensure');

  assert.equal(again.status, 0, again.stderr);
  assert.equal(await saved(), password, 'ensure replaced a saved credential');
  assert.equal(await server(), password);
  assert.equal(await alters(), before, 'ensure altered root again');
});

test('ensure sets a saved credential that never reached root', async (t) => {
  const { home, file, run, server } = await hub(t);
  const password = 'c'.repeat(48);
  await mkdir(join(home, '.config/beads-hub'), { recursive: true });
  await writeFile(file, `[127.0.0.1:18130]\npassword = ${password}\n`, {
    mode: 0o600
  });

  const result = run('ensure');

  assert.equal(result.status, 0, result.stderr);
  assert.equal(await server(), password, SECURE);
});

test('ensure refuses, naming the fix, when root has an unknown password', async (t) => {
  const { run, server } = await hub(t, 'd'.repeat(48));

  const result = run('ensure');

  assert.equal(result.status, 1);
  assert.match(result.stderr, /put it in .*dolt-credentials and rerun deploy/);
  assert.equal(await server(), 'd'.repeat(48));
});

test('ensure refuses a world-readable credential and leaves root alone', async (t) => {
  const { home, file, run, server } = await hub(t);
  await mkdir(join(home, '.config/beads-hub'), { recursive: true });
  await writeFile(file, `[127.0.0.1:18130]\npassword = ${'e'.repeat(48)}\n`);
  await chmod(file, 0o644);

  const result = run('ensure');

  assert.equal(result.status, 1);
  assert.match(result.stderr, /mode 0600/);
  assert.equal(await server(), '');
});

test('ensure will not replace an unrelated Beads credentials file', async (t) => {
  const { home, run, server } = await hub(t);
  const foreign = join(home, '.config/beads/credentials');
  await mkdir(join(foreign, '..'), { recursive: true });
  await writeFile(foreign, '[db.example.test:3306]\npassword = other\n', {
    mode: 0o600
  });

  const result = run('ensure');

  assert.equal(result.status, 1);
  assert.match(result.stderr, /move its sections into .*dolt-credentials/);
  assert.equal(
    await readFile(foreign, 'utf8'),
    '[db.example.test:3306]\npassword = other\n'
  );
  assert.equal(await server(), '');
});

test('sql runs stdin as root without putting the password in argv', async (t) => {
  const { run, saved, log } = await hub(t);
  assert.equal(run('ensure').status, 0);

  const result = run('sql', 'SELECT 2;\n');

  assert.equal(result.status, 0, result.stderr);
  assert.match(await log(), /^SELECT 2;$/m);
  const password = await saved();
  assert.ok(password);
  assert.ok(
    !(await log('argv.log')).includes(password),
    'The Dolt root password must not appear in argv: dolt-root.sh passes it as DOLT_CLI_PASSWORD'
  );
});

test('with-password gives a command the saved password in BEADS_DOLT_PASSWORD, not argv', async (t) => {
  const { run, saved } = await hub(t);
  assert.equal(run('ensure').status, 0);

  const result = run('with-password', '', [
    'bash',
    '-c',
    'printf "%s|%s" "$BEADS_DOLT_PASSWORD" "$*"',
    'bd',
    'init'
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, (await saved()) + '|init');
});

test('with-password refuses to run without a command', async (t) => {
  const { run } = await hub(t);
  assert.equal(run('ensure').status, 0);
  assert.notEqual(run('with-password').status, 0);
});
