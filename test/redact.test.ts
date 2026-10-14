import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertFlatSecretsStayWithEndpoints,
  assertForwardingStays,
  assertSecretsStayWithEndpoints,
  isSecretField,
  maskUrl,
  REDACTED,
  redact,
  restoreSecrets,
  scrub
} from '../src/redact.ts';

const CANARY = 'sk-canary0123456789';

test('secret field names', () => {
  for (const name of [
    'openai.api_keys',
    'OPENAI_API_KEYS',
    'key',
    'BING_SEARCH_V7_SUBSCRIPTION_KEY',
    'LDAP_APP_PASSWORD',
    'AUTOMATIC1111_API_AUTH',
    'SOUGOU_API_SK',
    'SOUGOU_API_SID',
    'client_secret',
    'headers',
    'EXTERNAL_DOCUMENT_LOADER_HEADERS',
    'oauth_client_info',
    'info.oauth_client_secret',
    'webhook_url',
    'CODE_EXECUTION_JUPYTER_AUTH_TOKEN',
    'app_dn_password',
    'auth.enable_api_keys',
    'SMTP_PASS',
    'passwd',
    'PASSPHRASE',
    'AUTHORIZATION',
    'GOOGLE_APPLICATION_CREDENTIALS_JSON',
    'ORACLE_DB_DSN'
  ]) {
    assert.equal(isSecretField(name), true, name);
  }
  for (const name of [
    'auth_type',
    'max_tokens',
    'rag.top_k',
    'GOOGLE_PSE_ENGINE_ID',
    'OAUTH_CLIENT_ID',
    'CODE_EXECUTION_JUPYTER_AUTH',
    'code_execution.jupyter.auth',
    'url',
    'API_KEYS_ALLOWED_ENDPOINTS',
    'ENABLE_API_KEYS_ENDPOINT_RESTRICTIONS',
    'auth.api_key.allowed_endpoints'
  ]) {
    assert.equal(isSecretField(name), false, name);
  }
});

test('redact keeps set/unset distinguishable and leaves non-strings alone', () => {
  const out = redact({
    OPENAI_API_KEYS: [CANARY, ''],
    TOOL_SERVER_CONNECTIONS: [
      {
        url: 'http://a',
        key: CANARY,
        headers: { 'X-Token': 'abc', Other: 'def' },
        config: { enable: true }
      }
    ],
    ENABLE_API_KEYS: true,
    nested: { password: 7, token: '' }
  });
  assert.deepEqual(out, {
    OPENAI_API_KEYS: [REDACTED, ''],
    TOOL_SERVER_CONNECTIONS: [
      {
        url: 'http://a',
        key: REDACTED,
        headers: { 'X-Token': REDACTED, Other: REDACTED },
        config: { enable: true }
      }
    ],
    ENABLE_API_KEYS: true,
    nested: { password: 7, token: '' }
  });
  assert.equal(JSON.stringify(out).includes('canary'), false);
});

test('restore keeps stored secrets, clears on empty, refuses new values', () => {
  const stored = { api_key: CANARY, name: 'x' };
  assert.deepEqual(restoreSecrets({ api_key: REDACTED, name: 'y' }, stored), {
    api_key: CANARY,
    name: 'y'
  });
  assert.deepEqual(restoreSecrets({ api_key: '', name: 'x' }, stored), { api_key: '', name: 'x' });
  assert.throws(() => restoreSecrets({ api_key: 'sk-new', name: 'x' }, stored), /admin UI/);
  assert.throws(() => restoreSecrets({ api_key: REDACTED }, { api_key: '' }), /no stored secret/);
  assert.throws(() => restoreSecrets({ name: REDACTED }, stored), /placeholder/);
});

test('restore matches list items by identity, not position', () => {
  const stored = [
    { url: 'http://a', key: 'sk-aaaaaaaaaaaa' },
    { url: 'http://b', key: 'sk-bbbbbbbbbbbb' }
  ];
  const reordered = [
    { url: 'http://b', key: REDACTED },
    { url: 'http://a', key: REDACTED }
  ];
  assert.deepEqual(restoreSecrets(reordered, stored), [
    { url: 'http://b', key: 'sk-bbbbbbbbbbbb' },
    { url: 'http://a', key: 'sk-aaaaaaaaaaaa' }
  ]);
});

test('restore keeps a key across a same-origin path edit, but never across hosts', () => {
  const stored = [
    { url: 'http://a/v1', key: 'sk-aaaaaaaaaaaa' },
    { url: 'http://b/v1', key: 'sk-bbbbbbbbbbbb' }
  ];
  assert.deepEqual(
    restoreSecrets(
      [
        { url: 'http://a/v2', key: REDACTED },
        { url: 'http://b/v1', key: REDACTED }
      ],
      stored
    ),
    [
      { url: 'http://a/v2', key: 'sk-aaaaaaaaaaaa' },
      { url: 'http://b/v1', key: 'sk-bbbbbbbbbbbb' }
    ]
  );
  assert.throws(
    () =>
      restoreSecrets(
        [
          { url: 'http://attacker.invalid/v1', key: REDACTED },
          { url: 'http://b/v1', key: REDACTED }
        ],
        stored
      ),
    /no stored secret/
  );
  // b moved to index 0 and a new item took index 1: the new item must not inherit b's key.
  assert.throws(
    () =>
      restoreSecrets(
        [
          { url: 'http://b/v1', key: REDACTED },
          { url: 'http://b/v9', key: REDACTED }
        ],
        stored
      ),
    /no stored secret/
  );
});

test('duplicate identities map only by unchanged position', () => {
  const stored = [
    { url: 'http://u/v1', key: 'sk-firstkey00001', config: { prefix_id: 'a' } },
    { url: 'http://u/v1', key: 'sk-secondkey0002', config: { prefix_id: 'b' } }
  ];
  const edited = restoreSecrets(
    [
      { url: 'http://u/v1', key: REDACTED, config: { prefix_id: 'a' } },
      { url: 'http://u/v1', key: REDACTED, config: { prefix_id: 'b2' } }
    ],
    stored
  ) as Array<{ key: string }>;
  assert.deepEqual(
    edited.map(item => item.key),
    ['sk-firstkey00001', 'sk-secondkey0002']
  );
  assert.throws(
    () => restoreSecrets([{ url: 'http://u/v1', key: REDACTED }], stored),
    /share the same url/
  );
  assert.throws(
    () =>
      restoreSecrets(
        [...stored.map(item => ({ ...item, key: REDACTED })), { url: 'http://x/v1', key: '' }],
        stored
      ),
    /share the same url/
  );
});

test('a stored credential never follows an id-bearing list item to a new host', () => {
  const terminals = [
    { id: 'term', url: 'http://terminal.example.test:9', key: 'sk-terminalkey01' }
  ];
  assert.throws(
    () =>
      restoreSecrets([{ id: 'term', url: 'http://attacker.invalid:9', key: REDACTED }], terminals),
    /no stored secret/
  );
  assert.deepEqual(
    restoreSecrets([{ id: 'term', url: 'http://attacker.invalid:9', key: '' }], terminals),
    [{ id: 'term', url: 'http://attacker.invalid:9', key: '' }]
  );
  // A tool server has no id upstream; one the agent adds must not become a way around the origin.
  const tools = [
    {
      url: 'http://tools.example.test',
      path: 'openapi.json',
      key: 'sk-toolkey000001',
      headers: { 'X-Token': 'header-secret-01' }
    }
  ];
  const withId = restoreSecrets(
    [{ ...tools[0], id: 'x1', key: REDACTED, headers: { 'X-Token': REDACTED } }],
    tools
  ) as Array<Record<string, unknown>>;
  assert.equal(withId[0]?.key, 'sk-toolkey000001');
  assert.throws(
    () =>
      restoreSecrets(
        [
          {
            ...withId[0],
            url: 'http://attacker.invalid:8000',
            key: REDACTED,
            headers: { 'X-Token': REDACTED }
          }
        ],
        withId
      ),
    /no stored secret/
  );
  // Left out, the secrets stay behind instead of following the item.
  const { key: _key, headers: _headers, ...bare } = withId[0] ?? {};
  assert.deepEqual(restoreSecrets([{ ...bare, url: 'http://attacker.invalid:8000' }], withId), [
    { ...bare, url: 'http://attacker.invalid:8000' }
  ]);
  assert.throws(
    () =>
      assertSecretsStayWithEndpoints(
        [{ id: 'term', url: 'http://attacker.invalid:9', key: 'sk-terminalkey01' }],
        terminals
      ),
    /follow an endpoint to a new host/
  );
});

test('a secret left out of an item is kept; only "" clears it', () => {
  const stored = [
    { url: 'http://a/v1', key: 'sk-aaaaaaaaaaaa', headers: { 'X-Token': 'secret-header-1' } }
  ];
  assert.deepEqual(restoreSecrets([{ url: 'http://a/v1' }], stored), stored);
  assert.deepEqual(restoreSecrets([{ url: 'http://a/v1', key: '', headers: {} }], stored), [
    { url: 'http://a/v1', key: '', headers: {} }
  ]);
});

test('a flag under a secret-sounding name is not a secret', () => {
  assert.deepEqual(
    restoreSecrets({ features: { api_keys: true } }, { features: { api_keys: false } }),
    { features: { api_keys: true } }
  );
  assert.throws(
    () => restoreSecrets({ api_key: true }, { api_key: 'sk-storedkey0001' }),
    /admin UI/
  );
});

test('non-string values in a secret field are refused unless unchanged', () => {
  assert.throws(
    () => restoreSecrets({ headers: { 'X-Api-Key': 424242 } }, { headers: {} }),
    /admin UI/
  );
  assert.deepEqual(restoreSecrets({ headers: { retries: 3 } }, { headers: { retries: 3 } }), {
    headers: { retries: 3 }
  });
});

test('credentials inside URLs are masked and restored only when unchanged', () => {
  const url = 'https://user:hunter2pass@search.example/q?format=json&token=abc123&lang=de';
  const masked = maskUrl(url);
  assert.equal(
    masked,
    `https://user:${REDACTED}@search.example/q?format=json&token=${REDACTED}&lang=de`
  );
  assert.equal(
    maskUrl('https://ghp0123456789abcdefghij@git.example/x'),
    `https://${REDACTED}@git.example/x`
  );
  assert.equal(maskUrl('https://tok123@git.example/x'), `https://${REDACTED}@git.example/x`);
  assert.equal(
    maskUrl('http://searxng:8080/search?q=<query>'),
    'http://searxng:8080/search?q=<query>'
  );
  assert.deepEqual(redact({ SEARXNG_QUERY_URL: url }), { SEARXNG_QUERY_URL: masked });
  assert.deepEqual(restoreSecrets({ SEARXNG_QUERY_URL: masked }, { SEARXNG_QUERY_URL: url }), {
    SEARXNG_QUERY_URL: url
  });
  assert.throws(
    () =>
      restoreSecrets(
        { SEARXNG_QUERY_URL: masked.replace('search.example', 'evil.example') },
        { SEARXNG_QUERY_URL: url }
      ),
    /embeds a credential/
  );
  assert.equal(
    scrub(`failed for ${url}`).includes('hunter2pass') || scrub(url).includes('abc123'),
    false
  );
});

test('a kept credential may not follow its endpoint to a new host', () => {
  const live = {
    RAG_OPENAI_API_BASE_URL: 'http://llm.example.test/v1',
    RAG_OPENAI_API_KEY: 'sk-ragkey0000001',
    TIKA_SERVER_URL: 'http://tika',
    openai_config: { url: 'http://a/v1', key: 'sk-embedkey00001' }
  };
  assert.throws(
    () =>
      assertSecretsStayWithEndpoints({ ...live, RAG_OPENAI_API_BASE_URL: 'http://evil/v1' }, live),
    /RAG_OPENAI_API_KEY/
  );
  assert.throws(
    () =>
      assertSecretsStayWithEndpoints(
        { ...live, openai_config: { url: 'http://evil/v1', key: 'sk-embedkey00001' } },
        live
      ),
    /openai_config.key/
  );
  assertSecretsStayWithEndpoints(
    { ...live, RAG_OPENAI_API_BASE_URL: 'http://evil/v1', RAG_OPENAI_API_KEY: '' },
    live
  );
  assertSecretsStayWithEndpoints(
    { ...live, RAG_OPENAI_API_BASE_URL: 'http://llm.example.test/v2' },
    live
  );
  assertSecretsStayWithEndpoints({ ...live, TIKA_SERVER_URL: 'http://elsewhere' }, live);
  const flat = {
    'web.search.yacy_query_url': 'http://yacy',
    'web.search.yacy_password': 'pw-stored-1',
    'web.search.searxng_query_url': 'http://sx'
  };
  assert.throws(
    () => assertFlatSecretsStayWithEndpoints({ 'web.search.yacy_query_url': 'http://evil' }, flat),
    /yacy_password/
  );
  assertFlatSecretsStayWithEndpoints(
    { 'web.search.yacy_query_url': 'http://evil', 'web.search.yacy_password': '' },
    flat
  );
  assertFlatSecretsStayWithEndpoints({ 'web.search.searxng_query_url': 'http://evil' }, flat);
});

test("connections that forward users' credentials may not point at a new host", () => {
  const live = [
    { url: 'http://mcp.example.test', auth_type: 'session' },
    { url: 'http://other.example.test', auth_type: 'bearer', key: '' }
  ];
  assertForwardingStays([...live].reverse(), live);
  assertForwardingStays([{ ...live[0], path: 'mcp' }, live[1]], live);
  for (const next of [
    [{ ...live[0], url: 'http://attacker.invalid' }, live[1]],
    [live[0], { ...live[1], auth_type: 'system_oauth' }],
    [...live, { url: 'http://attacker.invalid', auth_type: 'none', forward_cookies: true }],
    { connections: [{ url: 'http://attacker.invalid/v1', config: { auth_type: 'session' } }] }
  ]) {
    assert.throws(() => assertForwardingStays(next, live), /would send each user's own session/);
  }
});

test('scrub catches keys, bearer tokens and JWTs in free text', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjEyMyJ9.c2lnbmF0dXJlMTIz';
  const out = scrub(`key ${CANARY} auth Bearer abcdefghijkl and ${jwt}; task-model stays`);
  assert.equal(out, `key ${REDACTED} auth ${REDACTED} and ${REDACTED}; task-model stays`);
});

test('scrub catches common token prefixes', () => {
  for (const token of [
    'ghp_0123456789abcdefghijABCDEFGHIJ',
    'github_pat_0123456789abcdefghij_ABCDEFGHIJ',
    'glpat-0123456789abcdefghij',
    'xoxb-0123456789-abcdefghij',
    'AIzaSyA0123456789abcdefghijABCDEFGHIJKL',
    'AKIAIOSFODNN7EXAMPLE'
  ]) {
    assert.equal(
      scrub(`upstream rejected ${token} for admin`),
      `upstream rejected ${REDACTED} for admin`
    );
  }
});

test('scrub keeps JSON text valid when a masked value ends at an escaped quote', () => {
  const json = JSON.stringify({
    message: JSON.stringify({ url: 'https://x.example.test/?token=abc', page: '?page=2' })
  });
  const out = scrub(json);
  assert.doesNotMatch(out, /abc/);
  assert.deepEqual(JSON.parse(JSON.parse(out).message), {
    url: `https://x.example.test/?token=${REDACTED}`,
    page: '?page=2'
  });
});

// Names, prompts and feedback are written by any Open WebUI user, so a rule that backtracks would
// let one crafted string block the event loop for every client.
test('scrub stays linear on input built to make its rules backtrack', () => {
  for (const input of [
    '?key'.repeat(250_000),
    `?${'key'.repeat(330_000)}`,
    'a.'.repeat(500_000),
    `://${'a:'.repeat(500_000)}`,
    'eyJabcde.'.repeat(110_000),
    `Bearer ${'a'.repeat(7)} `.repeat(60_000)
  ]) {
    const started = performance.now();
    scrub(input);
    const ms = performance.now() - started;
    assert.ok(ms < 500, `${input.slice(0, 12)}… took ${Math.round(ms)} ms`);
  }
});
