import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

/**
 * @param {import('express').Request} request
 * @param {import('express').Response} response
 * @param {(server:McpServer)=>void} register
 */
export async function serveMcp(request, response, register) {
  if (request.method !== 'POST') {
    response.set('Allow', 'POST').status(405).end();
    return;
  }

  let body;
  try {
    body = JSON.parse(response.locals.raw_body.toString('utf8'));
  } catch {
    response.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32700, message: 'Parse error' },
      id: null
    });
    return;
  }
  const server = new McpServer({ name: 'Beads Hub', version: '1.0.0' });
  register(server);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(request, response, body);
  } finally {
    await server.close();
  }
}
