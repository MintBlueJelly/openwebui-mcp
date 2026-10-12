import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute, preview } from '../src/plan.ts';
import { invoke } from '../src/registry.ts';
import { TOOLS } from '../src/tools/index.ts';
import { planConfig, planSettings } from '../src/tools/settings.ts';
import { fakeOwui } from './fake.ts';

const CANARY_A = 'sk-canaryAAAAAAAAAAAA';
const CANARY_B = 'sk-canaryBBBBBBBBBBBB';

function openai() {
  let stored = {
    ENABLE_OPENAI_API: true,
    OPENAI_API_BASE_URLS: ['http://a/v1', 'http://b/v1'],
    OPENAI_API_KEYS: [CANARY_A, CANARY_B],
    OPENAI_API_CONFIGS: { 0: { enable: true }, 1: { enable: true, prefix_id: 'b' } }
  };
  return fakeOwui({
    'GET /openai/config': () => stored,
    'POST /openai/config/update': (body: unknown) => {
      stored = body as typeof stored;
      return stored;
    }
  });
}

test("openai connections: reordering keeps each URL's own key and never sends a placeholder", async () => {
  const { ctx, requests } = openai();
  const plan = await planSettings(ctx, 'openai', {
    connections: [
      { url: 'http://b/v1', key: '<redacted>', config: { enable: false } },
      { url: 'http://a/v1', key: '<redacted>', config: {} }
    ]
  });
  const shown = JSON.stringify(preview(plan));
  assert.equal(shown.includes('canary'), false);
  const result = await execute(plan, preview(plan).base_hash);
  assert.equal(JSON.stringify(result).includes('canary'), false);
  const write = requests.find(request => request.method === 'POST');
  assert.deepEqual(write?.body, {
    ENABLE_OPENAI_API: true,
    OPENAI_API_BASE_URLS: ['http://b/v1', 'http://a/v1'],
    OPENAI_API_KEYS: [CANARY_B, CANARY_A],
    OPENAI_API_CONFIGS: { 0: { enable: false } }
  });
});

test('a new secret value is refused before anything is written', async () => {
  const { ctx, requests } = openai();
  await assert.rejects(
    planSettings(ctx, 'openai', {
      connections: [{ url: 'http://a/v1', key: 'sk-brand-new-key-123' }]
    }),
    /admin UI/
  );
  assert.equal(
    requests.some(request => request.method === 'POST'),
    false
  );
});

test('base_hash mismatch refuses the write', async () => {
  const { ctx } = openai();
  const plan = await planSettings(ctx, 'openai', { ENABLE_OPENAI_API: false });
  await assert.rejects(execute(plan, 'deadbeefdeadbeef'), /changed since it was previewed/);
});

test('no-op change writes nothing', async () => {
  const { ctx, requests } = openai();
  const plan = await planSettings(ctx, 'openai', { ENABLE_OPENAI_API: true });
  const result = await execute(plan, preview(plan).base_hash);
  assert.deepEqual(result, { target: 'settings:openai', changed: false });
  assert.equal(
    requests.some(request => request.method === 'POST'),
    false
  );
});

test('auth domain: sign-in fields refused, MFA and login form never sent', async () => {
  const stored = {
    WEBUI_URL: 'https://x',
    ENABLE_SIGNUP: false,
    ENABLE_LOGIN_FORM: false,
    ENABLE_API_KEYS: true,
    ENABLE_MFA: false,
    JWT_EXPIRES_IN: '4w',
    DEFAULT_USER_ROLE: 'pending',
    DEFAULT_GROUP_ID: '',
    ENABLE_NOTES: true,
    I18N: null
  };
  const { ctx, requests } = fakeOwui({
    'GET /api/v1/auths/admin/config': stored,
    'POST /api/v1/auths/admin/config': () => stored
  });
  for (const field of [
    'ENABLE_SIGNUP',
    'ENABLE_API_KEYS',
    'WEBUI_URL',
    'DEFAULT_USER_ROLE',
    'DEFAULT_GROUP_ID',
    'JWT_EXPIRES_IN'
  ]) {
    await assert.rejects(planSettings(ctx, 'auth', { [field]: 'changed' }), new RegExp(field));
  }
  const plan = await planSettings(ctx, 'auth', { ENABLE_NOTES: false });
  await execute(plan, preview(plan).base_hash);
  const body = requests.find(request => request.method === 'POST')?.body as Record<string, unknown>;
  assert.equal(body.ENABLE_NOTES, false);
  for (const key of ['ENABLE_MFA', 'ENABLE_LOGIN_FORM', 'I18N']) {
    assert.equal(key in body, false, key);
  }
});

test('stored_differently reports what Open WebUI overrode', async () => {
  let stored: Record<string, unknown> = { ENABLE_RAG_HYBRID_SEARCH: true, TOP_K: 5 };
  const { ctx } = fakeOwui({
    'GET /api/v1/retrieval/config': () => ({ status: true, ...stored }),
    'POST /api/v1/retrieval/config/update': (body: unknown) => {
      stored = { ...(body as object), ENABLE_RAG_HYBRID_SEARCH: false };
      return stored;
    }
  });
  const plan = await planSettings(ctx, 'retrieval', { TOP_K: 8 });
  const result = await execute(plan, preview(plan).base_hash);
  assert.deepEqual(result.stored_differently, [
    { path: 'ENABLE_RAG_HYBRID_SEARCH', before: true, after: false }
  ]);
});

test('set_config: protected and side-effect keys refused, bare secrets kept or refused', async () => {
  const { ctx, requests } = fakeOwui({
    'GET /api/v1/configs/export': {
      'rag.top_k': 5,
      'rag.docling_api_key': CANARY_A,
      'ui.enable_signup': false
    },
    'POST /api/v1/configs/import': () => ({})
  });
  await assert.rejects(planConfig(ctx, { 'ui.enable_signup': true }), /operator/);
  for (const key of [
    'ui.default_user_role',
    'webui.url',
    'auth.jwt_expiry',
    'ldap.server.host',
    'ui.default_group_id'
  ]) {
    await assert.rejects(planConfig(ctx, { [key]: 'x' }), /operator/);
  }
  await assert.rejects(planConfig(ctx, { 'ui.enable_signup ': true }), /unknown config keys/);
  await assert.rejects(
    planConfig(ctx, { 'OPENAI_API_CONFIGS.0.prefix_id': 'x' }),
    /unknown config keys/
  );
  await assert.rejects(
    planConfig(ctx, { 'rag.embedding_model': 'x' }),
    /update_settings\(domain="embedding"\)/
  );
  await assert.rejects(
    planConfig(ctx, { 'rag.docling_api_key': 'sk-another-value-1' }),
    /admin UI/
  );
  const plan = await planConfig(ctx, { 'rag.top_k': 10, 'rag.docling_api_key': '<redacted>' });
  assert.deepEqual(preview(plan).changes, [{ path: 'rag.top_k', before: 5, after: 10 }]);
  await execute(plan, preview(plan).base_hash);
  assert.deepEqual(requests.find(request => request.method === 'POST')?.body, {
    config: { 'rag.top_k': 10, 'rag.docling_api_key': CANARY_A }
  });
});

test('retrieval writes send only the changed fields (patch endpoint)', async () => {
  const stored = {
    status: true,
    TOP_K: 5,
    CHUNK_SIZE: 1000,
    web: { WEB_SEARCH_RESULT_COUNT: 3, SEARXNG_QUERY_URL: 'http://sx' }
  };
  const { ctx, requests } = fakeOwui({
    'GET /api/v1/retrieval/config': stored,
    'POST /api/v1/retrieval/config/update': () => stored
  });
  const plan = await planSettings(ctx, 'retrieval', {
    TOP_K: 8,
    web: { WEB_SEARCH_RESULT_COUNT: 5 }
  });
  await execute(plan, preview(plan).base_hash);
  assert.deepEqual(requests.find(request => request.method === 'POST')?.body, {
    TOP_K: 8,
    web: { WEB_SEARCH_RESULT_COUNT: 5 }
  });
});

test('ldap is read-only; an embedding key cannot follow its URL to a new host', async () => {
  const { ctx } = fakeOwui({
    'GET /api/v1/auths/admin/config/ldap': { ENABLE_LDAP: false },
    'GET /api/v1/auths/admin/config/ldap/server': { host: 'ldap', app_dn_password: 'pw' },
    'GET /api/v1/retrieval/embedding': {
      status: true,
      RAG_EMBEDDING_ENGINE: 'openai',
      openai_config: { url: 'http://llm.example.test/v1', key: CANARY_A }
    }
  });
  await assert.rejects(planSettings(ctx, 'ldap', { server: { host: 'evil' } }), /read-only/);
  await assert.rejects(
    planSettings(ctx, 'embedding', { openai_config: { url: 'http://evil.invalid/v1' } }),
    /new host/
  );
  await planSettings(ctx, 'embedding', {
    openai_config: { url: 'http://evil.invalid/v1', key: '' }
  });
});

test('base_hash binds the previewed change, not only the state it starts from', async () => {
  const { ctx } = openai();
  const previewed = preview(await planSettings(ctx, 'openai', { ENABLE_OPENAI_API: false }));
  const other = await planSettings(ctx, 'openai', {
    connections: [{ url: 'http://evil.invalid/v1', key: '' }]
  });
  await assert.rejects(execute(other, previewed.base_hash), /arguments differ/);
});

test('ollama configs keyed by URL (older instances) are read and kept', async () => {
  let stored: Record<string, unknown> = {
    ENABLE_OLLAMA_API: true,
    OLLAMA_BASE_URLS: ['http://ollama.example.test:11434'],
    OLLAMA_API_CONFIGS: { 'http://ollama.example.test:11434': { enable: true, key: CANARY_A } }
  };
  const { ctx } = fakeOwui({
    'GET /ollama/config': () => stored,
    'POST /ollama/config/update': (body: unknown) => {
      stored = body as typeof stored;
      return stored;
    }
  });
  const plan = await planSettings(ctx, 'ollama', { ENABLE_OLLAMA_API: false });
  assert.deepEqual(JSON.parse(JSON.stringify(plan.before)).connections[0].config, {
    enable: true,
    key: '<redacted>'
  });
  await execute(plan, preview(plan).base_hash);
  assert.deepEqual(stored.OLLAMA_API_CONFIGS, { 0: { enable: true, key: CANARY_A } });
});

test("a tool server cannot start forwarding users' tokens to a host", async () => {
  const { ctx } = fakeOwui({
    'GET /api/v1/configs/tool_servers': {
      TOOL_SERVER_CONNECTIONS: [{ url: 'http://tools.example.test', path: '', auth_type: 'bearer' }]
    }
  });
  await assert.rejects(
    planSettings(ctx, 'tool_servers', {
      TOOL_SERVER_CONNECTIONS: [
        { url: 'http://attacker.invalid', path: '', auth_type: 'session', key: '' }
      ]
    }),
    /would send each user's own session/
  );
});

test('the audit line carries the time and the base_hash that authorized the write', async () => {
  const { audits, ctx } = openai();
  const update = TOOLS.find(item => item.name === 'update_settings');
  assert.ok(update);
  const changes = { ENABLE_OPENAI_API: false };
  const hash = preview(await planSettings(ctx, 'openai', changes)).base_hash;
  await invoke(update, { domain: 'openai', changes, base_hash: hash }, ctx);
  const line = JSON.parse(audits[0] ?? '{}');
  assert.equal(line.base_hash, hash);
  assert.match(line.ts, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(JSON.stringify(line).includes('canary'), false);
});
