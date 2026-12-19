// Loopback CLI gateway for local installs and the contract suite.
import { once } from 'node:events';
import process from 'node:process';
import { mountCli } from './cli.js';
import { LOOPBACK, createGatewayApp, createGatewayServer } from './http.js';

const [directory, project, port, core] = process.argv.slice(2);
const app = createGatewayApp();
mountCli(app, directory, project, fetch, core);
const server = createGatewayServer(app).listen(Number(port), LOOPBACK);
await once(server, 'listening');
console.log('gateway listening on ' + port);
