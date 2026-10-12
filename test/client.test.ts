import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowed } from '../src/client.ts';
import { fakeOwui, reply } from './fake.ts';

test('allowlist admits the config and workspace routes', () => {
  for (const [method, path] of [
    ['GET', '/api/v1/configs/export'],
    ['GET', '/api/v1/retrieval/config'],
    ['POST', '/api/v1/retrieval/config/update'],
    ['GET', '/api/v1/users/search'],
    ['GET', '/api/v1/users/u1/info'],
    ['GET', '/api/v1/tools/id/t1/valves'],
    ['GET', '/api/v1/analytics/models/openai/gpt-x/overview'],
    ['DELETE', '/api/v1/users/u1'],
    ['POST', '/api/v1/models/model/update']
  ] as const) {
    assert.equal(isAllowed(method, path), true, `${method} ${path}`);
  }
});

test('allowlist refuses every route that returns chats, messages or user secrets', () => {
  for (const [method, path] of [
    ['GET', '/api/v1/chats/'],
    ['GET', '/api/v1/chats/c1'],
    ['GET', '/api/v1/analytics/messages'],
    ['GET', '/api/v1/analytics/models/m1/chats'],
    ['GET', '/api/v1/evaluations/feedback/f1'],
    ['GET', '/api/v1/evaluations/feedbacks/all/export'],
    ['GET', '/api/v1/users/'],
    ['GET', '/api/v1/users/u1'],
    ['GET', '/api/v1/users/u1/oauth/sessions'],
    ['GET', '/api/v1/knowledge/k1/export'],
    ['GET', '/api/v1/knowledge/k1/files/pending'],
    ['GET', '/api/v1/auths/api_key'],
    ['POST', '/api/v1/auths/api_key'],
    ['POST', '/api/v1/models/sync'],
    ['POST', '/api/v1/functions/sync'],
    ['DELETE', '/api/v1/models/delete/all'],
    ['GET', '/api/v1/memories/'],
    ['GET', '/api/v1/files/'],
    ['GET', '/api/v1/functions/export']
  ] as const) {
    assert.equal(isAllowed(method, path), false, `${method} ${path}`);
  }
});

test('client refuses traversal, encoded separators and content query flags', async () => {
  const { client, requests } = fakeOwui({});
  await assert.rejects(client.get('/api/v1/knowledge/../chats/'), /allowlist/);
  await assert.rejects(client.get('/api/v1/users/a%2Foauth%2Fsessions/info'), /allowlist/);
  await assert.rejects(
    client.get('/api/v1/knowledge/k1/files', { include_content: true }),
    /include_content/
  );
  await assert.rejects(
    client.get('/api/v1/knowledge/k1/files', { INCLUDE_CONTENT: true }),
    /INCLUDE_CONTENT/
  );
  assert.equal(requests.length, 0);
});

test('an unsupported version is refused', async () => {
  const { client } = fakeOwui({}, { version: '0.13.0' });
  await assert.rejects(client.assertSupported(), /0\.13\.0 is not a supported version/);
});

test('version is cached', async () => {
  const { client, requests } = fakeOwui({});
  await client.version();
  await client.version();
  assert.equal(requests.filter(request => request.path === '/api/version').length, 1);
});

test('Open WebUI errors surface their detail', async () => {
  const { client } = fakeOwui({});
  await assert.rejects(client.get('/api/v1/configs/export'), /failed with 404: not found/);
});

test('validation errors keep location and message but never the echoed input', async () => {
  const { client } = fakeOwui({
    'POST /api/v1/configs/tool_servers': () =>
      reply(422, {
        detail: [
          {
            type: 'missing',
            loc: ['body', 'TOOL_SERVER_CONNECTIONS', 0, 'path'],
            msg: 'Field required',
            input: {
              url: 'http://x',
              key: 'zqREALTOOLSECRET42',
              headers: { 'X-Api-Token': 'zqREALHEADERSECRET' }
            }
          }
        ]
      })
  });
  await assert.rejects(client.post('/api/v1/configs/tool_servers', {}), (error: Error) => {
    assert.match(error.message, /422: body\.TOOL_SERVER_CONNECTIONS\.0\.path: Field required/);
    assert.equal(/zqREAL/.test(error.message), false);
    return true;
  });
});

test('free-text and non-JSON error bodies are scrubbed, capped or dropped', async () => {
  const { client } = fakeOwui({
    'GET /api/v1/configs/export': () =>
      reply(500, { detail: `boom sk-leakedkey000000 ${'x'.repeat(500)}` }),
    'GET /api/v1/retrieval/config': () => reply(502, '<html>upstream sk-leakedkey000000</html>')
  });
  await assert.rejects(
    client.get('/api/v1/configs/export'),
    (error: Error) => !error.message.includes('sk-leaked') && error.message.length < 400
  );
  await assert.rejects(
    client.get('/api/v1/retrieval/config'),
    (error: Error) => error.message === 'GET /api/v1/retrieval/config failed with 502'
  );
});

test('redirects are not followed', async () => {
  const { client, requests } = fakeOwui({
    'GET /api/v1/configs/export': () => reply(307, '', { location: '/api/v1/chats/all' })
  });
  await assert.rejects(client.get('/api/v1/configs/export'), /redirected \(307\); not followed/);
  assert.deepEqual(
    requests.map(request => request.path),
    ['/api/v1/configs/export']
  );
});

test('allowlist excludes pattern-matched routes no tool uses', () => {
  for (const [method, path] of [
    ['GET', '/api/v1/users/user/info'],
    ['GET', '/api/v1/knowledge/search/files'],
    ['GET', '/api/v1/groups/id/g1'],
    ['POST', '/api/v1/models/model/toggle'],
    ['POST', '/api/v1/skills/id/s1/toggle'],
    ['POST', '/api/v1/auths/admin/config/ldap'],
    ['POST', '/api/v1/auths/admin/config/ldap/server'],
    ['GET', '/api/v1/models/all'],
    ['GET', '/api/v1/users/u1/groups'],
    ['GET', '/api/v1/configs/namespace/oauth']
  ] as const) {
    assert.equal(isAllowed(method, path), false, `${method} ${path}`);
  }
});
