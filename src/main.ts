import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { OwuiClient } from './client.ts';
import { SUPPORTED_VERSIONS } from './domains.ts';
import { httpListener, serverFactory } from './server.ts';
import { TOOLS } from './tools/index.ts';

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    console.error(`${name} is required`);
    process.exit(1);
  }
  return value;
}

const mode = process.env.TOOL_MODE ?? 'full';
if (mode !== 'full' && mode !== 'search') {
  console.error(`TOOL_MODE must be "full" or "search", not "${mode}"`);
  process.exit(1);
}

const baseUrl = required('OPENWEBUI_URL');
const owui = new OwuiClient({
  baseUrl,
  apiKey: required('OPENWEBUI_API_KEY'),
  allowUnsupportedVersion: process.env.OPENWEBUI_ALLOW_UNSUPPORTED_VERSION === 'true'
});
const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8')
) as { version?: string };
const port = Number(process.env.PORT ?? 8000);

const handler = createMcpHandler(serverFactory(TOOLS, { owui }, mode, version ?? '0.0.0'), {
  onerror: error => console.error('mcp:', error.message)
});
const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map(name => name.trim())
  .filter(name => name !== '');
const server = createServer(httpListener(toNodeHandler(handler), allowedOrigins));

server.listen(port, () => {
  console.log(
    `openwebui-mcp ${version ?? 'dev'} on :${port}/mcp — mode=${mode} tools=${mode === 'full' ? TOOLS.length : 2} open_webui=${new URL(baseUrl).host} supported=${SUPPORTED_VERSIONS.join(',')}`
  );
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    server.close();
    void handler.close().finally(() => process.exit(0));
  });
}
