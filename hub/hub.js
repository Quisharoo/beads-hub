import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createAutomationApp } from './automation.js';
import { mountCli } from './cli.js';
import { enrollment, identityRoute, listenPrivate } from './enroll.js';
import { householdTools, mountHousehold } from './household.js';
import { LOOPBACK, createGatewayServer } from './http.js';
import { createGateway, workTools } from './tools.js';

async function main() {
  const [mode] = process.argv.slice(2);
  if (!['automation', 'public'].includes(mode) || process.argv.length !== 3) {
    throw new Error('Usage: hub.js public|automation');
  }
  const directory = process.env.BEADS_CONFIG_DIR;
  if (!directory) {
    throw new Error('BEADS_CONFIG_DIR is required');
  }
  const state = join(homedir(), '.local/state/beads-hub');
  const metadata = join(state, 'workspace/.beads/metadata.json');
  const { project_id } = z
    .object({ project_id: z.string() })
    .parse(JSON.parse(await readFile(metadata, 'utf8')));
  const gateway = createGateway(directory, project_id);
  let household;
  if (
    (mode === 'automation' || process.env.BEADS_PUBLIC_HOUSEHOLD === '1') &&
    existsSync(join(directory, 'household.json'))
  ) {
    const home = z
      .object({
        project_id: z.uuid(),
        dolt_database: z.literal('beads_household'),
        dolt_mode: z.literal('server'),
        dolt_server_port: z.literal(18130)
      })
      .parse(
        JSON.parse(
          await readFile(join(state, 'household/.beads/metadata.json'), 'utf8')
        )
      );
    if (home.project_id === project_id)
      throw new Error('Duplicate board project');
    household = createGateway(directory, home.project_id, 'household');
  }
  if (mode === 'automation') {
    const app = createAutomationApp(
      gateway,
      join(directory, 'automation.json')
    );
    if (household)
      mountHousehold(app, household, join(directory, 'household.json'));
    mountCli(app, directory, project_id);
    const binary = join(homedir(), 'services/beads-hub/bin/bd');
    app.locals.coreVersion = execFileSync(binary, ['--version'], {
      encoding: 'utf8'
    })
      .trim()
      .split(/\s+/)[2];
    identityRoute(app, directory, project_id);
    const config = await readFile(join(directory, 'enroll.json'), 'utf8').catch(
      (error) => {
        if (error.code !== 'ENOENT') throw error;
      }
    );
    if (config !== undefined) {
      const settings = JSON.parse(config);
      /** @type {Record<string,string[]>} */
      const spaces = household
        ? { work: workTools, household: householdTools }
        : { work: workTools };
      const listener = enrollment(
        app,
        directory,
        project_id,
        settings,
        Date.now,
        spaces
      );
      if (settings.redirect_uris) {
        const { createPublicApp } = await import('./public.js');
        await createPublicApp(gateway, {
          app: listener,
          approval: listener.approval,
          household,
          origin: 'https://' + settings.host,
          secret: (
            await readFile(join(directory, 'oauth-signing-key'), 'utf8')
          ).trim(),
          redirect_uris: z.array(z.string()).parse(settings.redirect_uris),
          labels: {},
          database_path: join(state, 'oauth/join.sqlite')
        });
      }
      createGatewayServer(listener).listen(18135, LOOPBACK);
    }
    await listenPrivate(app, directory);
    createGatewayServer(app).listen(18133, LOOPBACK);
    return;
  }

  const { createPublicApp } = await import('./public.js');
  const { app, close } = await createPublicApp(gateway, {
    household,
    origin: process.env.BEADS_PUBLIC_URL ?? '',
    secret: (
      await readFile(join(directory, 'oauth-signing-key'), 'utf8')
    ).trim(),
    github_client_id: process.env.BEADS_GITHUB_CLIENT_ID ?? '',
    github_client_secret: (
      await readFile(join(directory, 'github-client-secret'), 'utf8')
    ).trim(),
    owner_id: Number(process.env.BEADS_GITHUB_OWNER_ID),
    redirect_uris: z
      .array(z.string())
      .parse(JSON.parse(process.env.BEADS_OAUTH_REDIRECT_URIS ?? '[]')),
    labels: z
      .record(z.string(), z.string())
      .parse(JSON.parse(process.env.BEADS_OAUTH_CLIENT_LABELS ?? '{}')),
    database_path: join(state, 'oauth/oauth.sqlite')
  });
  const server = createGatewayServer(app).listen(18132, LOOPBACK);
  server.once('close', close);
}

if (
  process.argv[1] &&
  (await realpath(process.argv[1])) === fileURLToPath(import.meta.url)
) {
  try {
    await main();
  } catch {
    console.error(
      'Beads Hub startup failed. Check the release, project metadata, and listener configuration.'
    );
    process.exitCode = 1;
  }
}
