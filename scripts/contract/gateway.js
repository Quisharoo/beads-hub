// Runs the CLI gateway in front of a contract-test core.
// Usage: node gateway.mjs <config dir> <project id> <port> <core url>
import { once } from 'node:events';
import process from 'node:process';
import { mountCli } from '../../hub/cli.js';
import {
  LOOPBACK,
  createGatewayApp,
  createGatewayServer
} from '../../hub/http.js';

const [directory, project, port, core] = process.argv.slice(2);
const app = createGatewayApp();
mountCli(app, directory, project, fetch, core);
const server = createGatewayServer(app).listen(Number(port), LOOPBACK);
await once(server, 'listening');
console.log('gateway listening on ' + port);
