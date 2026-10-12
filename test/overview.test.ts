import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoke } from '../src/registry.ts';
import { TOOLS } from '../src/tools/index.ts';
import { fakeOwui, reply } from './fake.ts';

const overview = TOOLS.find(tool => tool.name === 'get_overview');

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  return first?.type === 'text' ? (first.text ?? '') : '';
}

function body(result: { content: Array<{ type: string; text?: string }> }): Record<string, any> {
  return JSON.parse(text(result).split('\n').slice(1).join('\n'));
}

test('an unreachable Open WebUI fails the overview and names the host and the cause', async () => {
  assert.ok(overview);
  const refused = fakeOwui({
    'GET /api/version': () => {
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    }
  });
  const result = await invoke(overview, {}, refused.ctx);
  assert.equal(result.isError, true);
  assert.match(
    text(result),
    /Open WebUI at http:\/\/owui\.test:8080 is unreachable \(ECONNREFUSED\)/
  );

  const slow = fakeOwui({
    'GET /api/version': () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    }
  });
  assert.match(text(await invoke(overview, {}, slow.ctx)), /no response within 30000 ms/);
});

test('a rejected key and failing counts are reported inside an overview that still answers', async () => {
  assert.ok(overview);
  const { ctx } = fakeOwui({
    'GET /api/v1/configs/export': () => reply(401, { detail: 'Not authenticated' }),
    'GET /api/v1/users/all': () => reply(500, { detail: 'boom' })
  });
  const result = await invoke(overview, {}, ctx);
  assert.equal(result.isError, undefined);
  const data = body(result);
  assert.match(data.open_webui.access, /cannot read the configuration: .*401: Not authenticated/);
  assert.match(String(data.counts.users.error), /500: boom/);
});

test('the overview still answers on an unsupported version, and says what refuses', async () => {
  assert.ok(overview);
  const { ctx } = fakeOwui({ 'GET /api/v1/configs/export': {} }, { version: '0.13.0' });
  const data = body(await invoke(overview, {}, ctx));
  assert.equal(data.open_webui.version, '0.13.0');
  assert.match(data.open_webui.support, /unsupported: .*every tool except get_overview refuses/);
  assert.equal(data.open_webui.access, 'ok');
  assert.equal(typeof data.settings_domains.retrieval, 'string');
});

test('the overview reports endpoint restrictions and a version override', async () => {
  assert.ok(overview);
  const { ctx } = fakeOwui({
    'GET /api/v1/configs/export': { 'auth.api_key.endpoint_restrictions': false }
  });
  const data = body(await invoke(overview, {}, ctx));
  assert.match(data.open_webui.api_key_endpoint_restrictions, /^off/);
  assert.equal(data.open_webui.version_override, undefined);
});
