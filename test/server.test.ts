import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { NOTICE } from '../src/registry.ts';
import { httpListener, serverFactory, type ToolMode } from '../src/server.ts';
import { TOOLS } from '../src/tools/index.ts';
import { fakeOwui } from './fake.ts';

function body(result: { content: Array<{ text: string }> }): unknown {
  const [notice, ...rest] = result.content[0]!.text.split('\n');
  assert.equal(notice, NOTICE);
  return JSON.parse(rest.join('\n'));
}

async function rpc(mode: ToolMode, method: string, params?: unknown, version = '0.12.0') {
  const { ctx } = fakeOwui(
    {
      'GET /api/v1/configs/export': { 'rag.top_k': 5, 'rag.openai.api_key': 'sk-canary0123456789' }
    },
    { version }
  );
  const handler = createMcpHandler(serverFactory(TOOLS, ctx, mode, 'test'));
  const response = await handler.fetch(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-11-25'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    })
  );
  const text = await response.text();
  const data = text.split('\n').find(line => line.startsWith('data: '));
  return JSON.parse(data ? data.slice(6) : text).result;
}

test('full mode lists every tool with annotations; names fit the client limit', async () => {
  const { tools } = await rpc('full', 'tools/list');
  assert.equal(tools.length, TOOLS.length);
  for (const tool of tools) {
    assert.match(tool.name, /^[a-z]+(_[a-z]+)+$/);
    // Clients and gateways prefix names (server, plugin, workload); 25 leaves ~40 of a 64 limit.
    assert.ok(tool.name.length <= 25, tool.name);
    assert.equal(typeof tool.annotations.readOnlyHint, 'boolean', tool.name);
  }
});

test('initialize advertises no list_changed notifications', async () => {
  const result = await rpc('full', 'initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 't', version: '1' }
  });
  assert.equal(result.capabilities.tools.listChanged, false);
});

test('resources and prompts answer empty lists, not -32601', async () => {
  assert.deepEqual(await rpc('full', 'resources/list'), { resources: [] });
  assert.deepEqual(await rpc('full', 'prompts/list'), { prompts: [] });
});

test('a tool call returns redacted output', async () => {
  const result = await rpc('full', 'tools/call', {
    name: 'get_config',
    arguments: { prefix: 'rag' }
  });
  assert.deepEqual(body(result), { 'rag.openai.api_key': '<redacted>', 'rag.top_k': 5 });
});

test('on an unsupported version every tool but get_overview is refused', async () => {
  const refused = await rpc('full', 'tools/call', { name: 'get_config', arguments: {} }, '0.13.0');
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /0\.13\.0 is not a supported version/);
});

test('search mode exposes two tools that find and call the rest', async () => {
  const { tools } = await rpc('search', 'tools/list');
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name).sort(), [
    'call_tool',
    'search_tools'
  ]);
  const found = JSON.parse(
    (
      await rpc('search', 'tools/call', {
        name: 'search_tools',
        arguments: { query: 'change rag settings', limit: 3 }
      })
    ).content[0].text
  );
  assert.ok(
    found.some((tool: { name: string }) => tool.name === 'update_settings'),
    JSON.stringify(found.map((tool: { name: string }) => tool.name))
  );
  const called = await rpc('search', 'tools/call', {
    name: 'call_tool',
    arguments: { name: 'get_config', arguments: { keys: ['rag.top_k'] } }
  });
  assert.deepEqual(body(called), { 'rag.top_k': 5 });
  const unknown = await rpc('search', 'tools/call', {
    name: 'call_tool',
    arguments: { name: 'drop_tables' }
  });
  assert.equal(unknown.isError, true);
  const invalid = await rpc('search', 'tools/call', {
    name: 'call_tool',
    arguments: { name: 'get_settings', arguments: { domain: 'nope' } }
  });
  assert.match(invalid.content[0].text, /invalid arguments for get_settings/);
});

test('/mcp refuses web pages on other origins; clients without Origin pass', async () => {
  const server = createServer(
    httpListener((_req, res) => res.writeHead(200).end('mcp'), ['tools.example.test'])
  );
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (origin?: string) =>
    (
      await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: origin === undefined ? {} : { origin }
      })
    ).status;
  try {
    assert.equal(await post(), 200);
    assert.equal(await post('http://localhost:6274'), 200);
    assert.equal(await post('https://tools.example.test'), 200);
    assert.equal(await post('http://attacker.example:8000'), 403);
    assert.equal(await post('null'), 403);
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/other`)).status, 404);
  } finally {
    server.close();
  }
});
