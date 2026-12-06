import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const PORT = 18134;
const local_authority = `${HOST}:${PORT}`;
const tailnet_authority = `${process.env.BEADS_EXPECTED_HOST}:8446`;
const origins = new Map([
  [local_authority, `http://${local_authority}`],
  [tailnet_authority, `https://${tailnet_authority}`]
]);

// The opt-in release installs the checksum-locked upstream npm distribution.
const upstream = new URL('../board/node_modules/beads-ui/', import.meta.url);
const { createApp } = await import(new URL('server/app.js', upstream).href);
const { attachWsServer } = await import(new URL('server/ws.js', upstream).href);
const { registerWorkspace } = await import(
  new URL('server/registry-watcher.js', upstream).href
);
const { watchDb } = await import(new URL('server/watcher.js', upstream).href);
const root_dir = process.cwd();
const app = createApp({
  host: HOST,
  port: PORT,
  root_dir,
  app_dir: fileURLToPath(new URL('app/', upstream)),
  url: `http://${local_authority}`
});
registerWorkspace({ path: root_dir, database: `${root_dir}/.beads` });

// Check browser origins before handing upgrades to upstream's WebSocket server.
const upstream_server = createServer();
const watcher = watchDb(root_dir, () => scheduleListRefresh());
const { scheduleListRefresh } = attachWsServer(upstream_server, {
  path: '/ws',
  root_dir,
  watcher
});

const server = createServer((req, res) => {
  if (!req.headers.host || !origins.has(req.headers.host)) {
    res.writeHead(403).end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  res.setHeader('X-Frame-Options', 'DENY');
  app(req, res);
});
server.on('upgrade', (req, socket, head) => {
  const expected_origin = req.headers.host && origins.get(req.headers.host);
  if (!expected_origin || req.headers.origin !== expected_origin) {
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  upstream_server.emit('upgrade', req, socket, head);
});
server.listen(PORT, HOST);
