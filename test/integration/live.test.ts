// Runs against a throwaway Open WebUI (test/integration/compose.yaml), never a real one: it signs
// up the first admin, seeds canary secrets and a canary chat, and writes everywhere.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { OwuiClient } from '../../src/client.ts';
import { DOMAINS } from '../../src/domains.ts';
import { equal } from '../../src/merge.ts';
import { type Context, NOTICE } from '../../src/registry.ts';
import { serverFactory } from '../../src/server.ts';
import { TOOLS } from '../../src/tools/index.ts';
import { readDomain } from '../../src/tools/settings.ts';

const BASE = process.env.OWUI_IT_URL ?? 'http://127.0.0.1:18080';
// Set when testing an Open WebUI release that is not in SUPPORTED_VERSIONS yet (a candidate).
const ALLOW_UNSUPPORTED = process.env.OWUI_IT_ALLOW_UNSUPPORTED === 'true';
// Unique per run, so the suite can be rerun against the same container.
const RUN = Date.now().toString(36);
// Values the container was started with or that the setup below seeds; none may ever be returned.
const CANARIES = [
  'canaryopenai',
  'canaryragkey',
  'canarysttkey',
  'canary-brave',
  'canarytoolkey',
  'canary-header',
  'canary-chat-message',
  'canary-valve-secret',
  'canary-url-pw',
  'canary-url-token',
  'canaryterminal',
  'canarydupkey'
];

let jwt = '';
let ctx: Context;
let call: (
  name: string,
  args?: Record<string, unknown>
) => Promise<{ text: string; isError: boolean; json: () => any }>;

async function raw(method: string, path: string, body?: unknown, token = jwt): Promise<any> {
  const response = await fetch(BASE + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

function assertNoCanary(label: string, text: string): void {
  for (const canary of CANARIES) {
    assert.equal(text.includes(canary), false, `${label} leaked ${canary}: ${text.slice(0, 300)}`);
  }
}

// Every write needs a preview first; this runs both with the same arguments.
async function previewAndWrite(
  target: Record<string, unknown>,
  tool: string,
  args: Record<string, unknown>
) {
  const preview = await call('preview_change', target);
  assert.equal(preview.isError, false, preview.text);
  return call(tool, { ...args, base_hash: preview.json().base_hash });
}

before(async () => {
  let healthy = false;
  for (let attempt = 0; attempt < 120 && !healthy; attempt++) {
    try {
      healthy = (await fetch(`${BASE}/health`)).ok;
    } catch {
      // not listening yet
    }
    if (!healthy) await new Promise(resolve => setTimeout(resolve, 2000));
  }
  if (!healthy) throw new Error(`Open WebUI at ${BASE} did not become healthy within 4 minutes`);
  const credentials = {
    email: 'admin@example.test',
    password: 'Integration-Test-1',
    name: 'Admin'
  };
  const session = await raw('POST', '/api/v1/auths/signup', credentials, '').catch(() =>
    raw('POST', '/api/v1/auths/signin', credentials, '')
  );
  jwt = session.token;
  const apiKey = (await raw('POST', '/api/v1/auths/api_key')).api_key;

  await raw('POST', '/api/v1/configs/tool_servers', {
    TOOL_SERVER_CONNECTIONS: [
      {
        url: 'http://127.0.0.1:9',
        path: 'openapi.json',
        type: 'openapi',
        auth_type: 'bearer',
        key: 'sk-canarytoolkey0001',
        headers: { 'X-Api-Token': 'canary-header-0001' },
        config: { enable: true },
        info: { id: 'canary', name: 'Canary tools' }
      }
    ]
  });
  await raw('POST', '/api/v1/configs/terminal_servers', {
    TERMINAL_SERVER_CONNECTIONS: [
      { id: 'term', name: 'Terminal', url: 'http://127.0.0.1:9', key: 'sk-canaryterminal0001' }
    ]
  });
  await raw('POST', '/api/v1/configs/banners', {
    banners: [
      {
        id: 'b1',
        type: 'info',
        title: 'IT',
        content: 'integration banner',
        dismissible: true,
        timestamp: 1
      }
    ]
  });
  await raw('POST', '/api/v1/configs/import', {
    config: {
      'web.search.searxng_query_url':
        'https://it:canary-url-pw@searxng.example/search?q=<query>&token=canary-url-token'
    }
  });
  await raw('POST', '/api/v1/chats/new', {
    chat: {
      title: 'canary chat',
      models: ['x'],
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'canary-chat-message',
          timestamp: Math.floor(Date.now() / 1000)
        }
      ],
      history: {
        currentId: 'm1',
        messages: { m1: { id: 'm1', role: 'user', content: 'canary-chat-message' } }
      }
    }
  });

  const owui = new OwuiClient({
    allowUnsupportedVersion: ALLOW_UNSUPPORTED,
    apiKey,
    baseUrl: BASE
  });
  ctx = { owui };
  const handler = createMcpHandler(serverFactory(TOOLS, ctx, 'full', 'it'));
  call = async (name, args = {}) => {
    const response = await handler.fetch(
      new Request('http://localhost/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-11-25'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      })
    );
    const body = await response.text();
    const line = body.split('\n').find(item => item.startsWith('data: '));
    const result = JSON.parse(line ? line.slice(6) : body).result;
    const full = result.content[0].text as string;
    assertNoCanary(name, full);
    assert.ok(full.startsWith(`${NOTICE}\n`), `${name}: missing data notice`);
    const text = full.slice(NOTICE.length + 1);
    return { text, isError: result.isError === true, json: () => JSON.parse(text) };
  };
});

test('every settings domain reads without leaking a secret', async () => {
  for (const domain of Object.keys(DOMAINS)) {
    const result = await call('get_settings', { domain });
    assert.equal(result.isError, false, `${domain}: ${result.text}`);
  }
  const tools = (await call('get_settings', { domain: 'tool_servers' })).json().settings;
  assert.equal(tools.TOOL_SERVER_CONNECTIONS[0].key, '<redacted>');
  assert.equal(tools.TOOL_SERVER_CONNECTIONS[0].headers['X-Api-Token'], '<redacted>');
  const searxng = (await call('get_config', { keys: ['web.search.searxng_query_url'] })).json()[
    'web.search.searxng_query_url'
  ];
  assert.equal(searxng, 'https://it:<redacted>@searxng.example/search?q=<query>&token=<redacted>');
});

test('the read tools leak no canary', async () => {
  for (const [name, args] of [
    ['get_overview', {}],
    ['get_config', {}],
    ['list_users', {}],
    ['list_groups', {}],
    ['get_usage_report', { by: 'summary' }],
    ['get_usage_report', { by: 'model' }],
    ['get_usage_report', { by: 'user' }],
    ['get_usage_report', { by: 'day' }],
    ['get_feedback_report', {}],
    ['list_workspace_items', { kind: 'model' }],
    ['list_workspace_items', { kind: 'model_override' }],
    ['list_workspace_items', { kind: 'tool' }],
    ['list_workspace_items', { kind: 'function' }],
    ['list_workspace_items', { kind: 'prompt' }],
    ['list_workspace_items', { kind: 'skill' }],
    ['list_workspace_items', { kind: 'knowledge' }]
  ] as const) {
    const result = await call(name, args);
    assert.equal(result.isError, false, `${name}: ${result.text}`);
  }
});

// The core safety property of whole-form POSTs: writing a domain's state back unchanged must
// leave every stored value as it was. Numbers and numeric strings compare equal (Open WebUI coerces
// form fields), and only the default fills listed here may appear — Open WebUI's admin UI
// produces the same on every save.
const FILLED: Record<string, string[]> = {
  'ui.banners': ['i18n'],
  'terminal_server.connections': [
    'id',
    'name',
    'enabled',
    'path',
    'key',
    'auth_type',
    'forward_cookies',
    'config',
    'server_type',
    'policy_id'
  ]
};
const NULL_FILLED = new Set(['chat.context_compaction.token_cap']);

function loose(value: unknown, fillable: string[] = [], reference?: unknown): unknown {
  if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      loose(item, fillable, Array.isArray(reference) ? reference[index] : undefined)
    );
  }
  if (typeof value === 'object' && value !== null) {
    const ref =
      typeof reference === 'object' && reference !== null
        ? (reference as Record<string, unknown>)
        : undefined;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => ref === undefined || key in ref || !fillable.includes(key))
        .map(([key, item]) => [key, loose(item, fillable, ref?.[key])])
    );
  }
  return value;
}

test('every writable domain round-trips without changing any stored value', async () => {
  const failures: string[] = [];
  for (const [name, domain] of Object.entries(DOMAINS)) {
    if (domain.write === undefined) continue;
    const exportBefore = await ctx.owui.get<Record<string, unknown>>('/api/v1/configs/export');
    const live = await readDomain(ctx, name);
    for (const request of domain.write(live, live)) await ctx.owui.post(request.path, request.body);
    const exportAfter = await ctx.owui.get<Record<string, unknown>>('/api/v1/configs/export');
    const changed = Object.keys({ ...exportBefore, ...exportAfter }).filter(key => {
      if (NULL_FILLED.has(key) && exportBefore[key] === null) return false;
      return !equal(
        loose(exportBefore[key]),
        loose(exportAfter[key], FILLED[key], exportBefore[key])
      );
    });
    if (changed.length) {
      failures.push(
        `${name}: ${changed.map(key => `${key} ${JSON.stringify(exportBefore[key])} → ${JSON.stringify(exportAfter[key])}`).join('; ')}`
      );
    }
  }
  assert.deepEqual(failures, []);
});

test('update_settings: preview, apply with base_hash, secrets kept, stale hash refused', async () => {
  const topK =
    ((await ctx.owui.get<Record<string, number>>('/api/v1/configs/export'))['rag.top_k'] ?? 3) + 1;
  const changes = { TOP_K: topK, web: { WEB_SEARCH_RESULT_COUNT: topK + 2 } };
  const preview = (
    await call('preview_change', { target: 'settings', domain: 'retrieval', changes })
  ).json();
  assert.deepEqual(
    preview.changes.map((change: { path: string }) => change.path),
    ['TOP_K', 'web.WEB_SEARCH_RESULT_COUNT']
  );
  const applied = (
    await call('update_settings', { domain: 'retrieval', changes, base_hash: preview.base_hash })
  ).json();
  assert.equal(applied.changed, true);
  const config = await ctx.owui.get<Record<string, unknown>>('/api/v1/configs/export');
  assert.equal(config['rag.top_k'], topK);
  assert.equal(config['web.search.brave_search_api_key'], 'canary-brave-0001');
  const stale = await call('update_settings', {
    domain: 'retrieval',
    changes: { TOP_K: topK + 1 },
    base_hash: preview.base_hash
  });
  assert.match(stale.text, /changed since it was previewed/);
});

test('a 422 from a whole-form write does not echo restored secrets', async () => {
  const live = (await call('get_settings', { domain: 'tool_servers' })).json().settings;
  const { path: _path, ...withoutPath } = live.TOOL_SERVER_CONNECTIONS[0];
  const changes = { TOOL_SERVER_CONNECTIONS: [withoutPath] };
  const result = await previewAndWrite(
    { target: 'settings', domain: 'tool_servers', changes },
    'update_settings',
    { domain: 'tool_servers', changes }
  );
  assert.equal(result.isError, true);
  assert.match(result.text, /422/);
});

test('openai connections: edit keeps the key, a new host or a duplicate-URL reorder is refused', async () => {
  const edit = {
    connections: [
      {
        url: 'http://127.0.0.1:9/v1',
        key: '<redacted>',
        config: { enable: true, prefix_id: `it${RUN}` }
      }
    ]
  };
  const edited = await previewAndWrite(
    { target: 'settings', domain: 'openai', changes: edit },
    'update_settings',
    { domain: 'openai', changes: edit }
  );
  assert.equal(edited.isError, false, edited.text);
  assert.deepEqual((await ctx.owui.get<Record<string, any>>('/openai/config')).OPENAI_API_KEYS, [
    'sk-canaryopenai000001'
  ]);

  const moved = await call('preview_change', {
    target: 'settings',
    domain: 'openai',
    changes: { connections: [{ url: 'http://attacker.invalid/v1', key: '<redacted>' }] }
  });
  assert.match(moved.text, /no stored secret/);

  // Two connections on one URL with different keys cannot be told apart, so secrets map by
  // position: edits (even a swap of their settings) keep each key in place; adding or removing is refused.
  const stored = await ctx.owui.get<Record<string, any>>('/openai/config');
  try {
    await raw('POST', '/openai/config/update', {
      ENABLE_OPENAI_API: true,
      OPENAI_API_BASE_URLS: ['http://127.0.0.1:9/v1', 'http://127.0.0.1:9/v1'],
      OPENAI_API_KEYS: ['sk-canarydupkeyA0001', 'sk-canarydupkeyB0002'],
      OPENAI_API_CONFIGS: { 0: { prefix_id: 'a' }, 1: { prefix_id: 'b' } }
    });
    const pair = [
      { url: 'http://127.0.0.1:9/v1', key: '<redacted>', config: { prefix_id: 'a' } },
      { url: 'http://127.0.0.1:9/v1', key: '<redacted>', config: { prefix_id: 'b2' } }
    ];
    const kept = await previewAndWrite(
      { target: 'settings', domain: 'openai', changes: { connections: pair } },
      'update_settings',
      { domain: 'openai', changes: { connections: pair } }
    );
    assert.equal(kept.isError, false, kept.text);
    assert.deepEqual((await ctx.owui.get<Record<string, any>>('/openai/config')).OPENAI_API_KEYS, [
      'sk-canarydupkeyA0001',
      'sk-canarydupkeyB0002'
    ]);
    assert.match(
      (
        await call('preview_change', {
          target: 'settings',
          domain: 'openai',
          changes: { connections: [pair[1]] }
        })
      ).text,
      /share the same url/
    );
    assert.match(
      (
        await call('preview_change', {
          target: 'settings',
          domain: 'openai',
          changes: { connections: [...pair, { url: 'http://127.0.0.1:9/v1', key: '' }] }
        })
      ).text,
      /share the same url/
    );
  } finally {
    await raw('POST', '/openai/config/update', {
      ENABLE_OPENAI_API: stored.ENABLE_OPENAI_API,
      OPENAI_API_BASE_URLS: stored.OPENAI_API_BASE_URLS,
      OPENAI_API_KEYS: stored.OPENAI_API_KEYS,
      OPENAI_API_CONFIGS: stored.OPENAI_API_CONFIGS
    });
  }
});

test('tool and terminal servers: a stored key never follows an item to a new host', async () => {
  const terminals = (await call('get_settings', { domain: 'terminal_servers' })).json().settings;
  const term = terminals.TERMINAL_SERVER_CONNECTIONS[0];
  const movedTerminal = await call('preview_change', {
    target: 'settings',
    domain: 'terminal_servers',
    changes: { TERMINAL_SERVER_CONNECTIONS: [{ ...term, url: 'http://attacker.invalid:9' }] }
  });
  assert.match(movedTerminal.text, /no stored secret/);

  // Tool servers have no id upstream, so an id the agent adds is stored; it must not let the
  // key follow a later URL change.
  const stored = await ctx.owui.get<Record<string, any>>('/api/v1/configs/tool_servers');
  try {
    const tools = (await call('get_settings', { domain: 'tool_servers' })).json().settings;
    const withId = [{ ...tools.TOOL_SERVER_CONNECTIONS[0], id: 'x1' }];
    const tagged = await previewAndWrite(
      { target: 'settings', domain: 'tool_servers', changes: { TOOL_SERVER_CONNECTIONS: withId } },
      'update_settings',
      { domain: 'tool_servers', changes: { TOOL_SERVER_CONNECTIONS: withId } }
    );
    assert.equal(tagged.isError, false, tagged.text);
    const moved = await call('preview_change', {
      target: 'settings',
      domain: 'tool_servers',
      changes: {
        TOOL_SERVER_CONNECTIONS: [{ ...withId[0], url: 'http://attacker.invalid:8000' }]
      }
    });
    assert.match(moved.text, /no stored secret/);
  } finally {
    await raw('POST', '/api/v1/configs/tool_servers', {
      TOOL_SERVER_CONNECTIONS: stored.TOOL_SERVER_CONNECTIONS
    });
  }
});

test('sign-in settings are refused through every path', async () => {
  for (const [target, changes] of [
    [{ target: 'settings', domain: 'auth' }, { DEFAULT_USER_ROLE: 'admin' }],
    [{ target: 'settings', domain: 'auth' }, { JWT_EXPIRES_IN: '-1' }],
    [{ target: 'settings', domain: 'auth' }, { WEBUI_URL: 'https://attacker.invalid' }],
    [{ target: 'settings', domain: 'ldap' }, { server: { host: 'attacker.invalid' } }],
    [{ target: 'config' }, { 'ui.default_user_role': 'admin' }],
    [{ target: 'config' }, { 'webui.url': 'https://attacker.invalid' }],
    [{ target: 'config' }, { 'ui.enable_signup': true }]
  ] as const) {
    const result = await call('preview_change', { ...target, changes });
    assert.equal(result.isError, true, `${JSON.stringify(changes)} was not refused`);
  }
});

test('set_config writes a key without a domain; unknown keys are refused', async () => {
  const locale =
    (await call('get_config', { keys: ['ui.default_locale'] })).json()['ui.default_locale'] ===
    'de-DE'
      ? 'fr-FR'
      : 'de-DE';
  const result = (
    await previewAndWrite(
      { target: 'config', changes: { 'ui.default_locale': locale } },
      'set_config',
      { changes: { 'ui.default_locale': locale } }
    )
  ).json();
  assert.equal(result.changed, true);
  assert.equal(
    (await call('get_config', { keys: ['ui.default_locale'] })).json()['ui.default_locale'],
    locale
  );
  assert.match(
    (await call('preview_change', { target: 'config', changes: { 'ui.default_locale ': 'x' } }))
      .text,
    /unknown config keys/
  );
});

test('prompt lifecycle: create, update, history, rollback, delete', async () => {
  const id = (
    await call('create_workspace_item', {
      kind: 'prompt',
      spec: {
        command: `it-summary-${RUN}`,
        name: 'IT summary',
        content: 'Summarise: {{CLIPBOARD}}'
      }
    })
  ).json().id;
  assert.ok(id);
  const changes = { content: 'Summarise briefly: {{CLIPBOARD}}', tags: ['it'] };
  const updated = await previewAndWrite(
    { target: 'workspace', kind: 'prompt', id, changes },
    'update_workspace_item',
    { kind: 'prompt', id, changes }
  );
  assert.equal(updated.isError, false, updated.text);
  const history = (await call('get_workspace_history', { kind: 'prompt', id })).json();
  assert.ok(history.length >= 2, JSON.stringify(history));
  // Both versions can share a created_at second, so find the first one by its missing parent.
  const first = history.find((entry: { parent_id: string | null }) => entry.parent_id === null).id;
  const rolled = (
    await call('rollback_workspace_item', { kind: 'prompt', id, version_id: first })
  ).json();
  assert.ok(rolled.changes.some((change: { path: string }) => change.path === 'content'));
  assert.equal((await call('delete_workspace_item', { kind: 'prompt', id })).isError, false);
});

test('model preset lifecycle', async () => {
  const id = `it-preset-${RUN}`;
  await call('create_workspace_item', {
    kind: 'model',
    spec: {
      id,
      name: `IT preset ${RUN}`,
      base_model_id: 'gpt-x',
      meta: { description: 'test' },
      params: { system: 'Be terse.' }
    }
  });
  const preview = (
    await call('preview_change', {
      target: 'workspace',
      kind: 'model',
      id,
      changes: { params: { temperature: 0.2 } }
    })
  ).json();
  assert.deepEqual(preview.changes, [{ path: 'params.temperature', after: 0.2 }]);
  await call('update_workspace_item', {
    kind: 'model',
    id,
    changes: { params: { temperature: 0.2 } },
    base_hash: preview.base_hash
  });
  const state = (await call('get_workspace_item', { kind: 'model', id })).json().state;
  assert.deepEqual(state.params, { system: 'Be terse.', temperature: 0.2 });
  assert.equal(state.meta.description, 'test');
  assert.ok(
    (await call('list_workspace_items', { kind: 'model', query: `IT preset ${RUN}` }))
      .json()
      .items.some((item: { id: string }) => item.id === id)
  );
  assert.equal((await call('delete_workspace_item', { kind: 'model', id })).isError, false);
});

test('function code, valves and activation: env defaults and password valves stay redacted', async () => {
  const id = `it_filter_${RUN}`;
  const content = [
    'import os',
    'from pydantic import BaseModel, Field',
    'class Filter:',
    '    class Valves(BaseModel):',
    '        priority: int = 0',
    '        upstream_token: str = Field(default=os.environ.get("BRAVE_SEARCH_API_KEY", ""), json_schema_extra={"input": {"type": "password"}})',
    '    def __init__(self):',
    '        self.valves = self.Valves()',
    '    def inlet(self, body: dict) -> dict:',
    '        return body'
  ].join('\n');
  const preview = (
    await call('preview_change', {
      target: 'code',
      kind: 'function',
      id,
      changes: { content, name: 'IT filter', description: 'test' }
    })
  ).json();
  assert.match(JSON.stringify(preview.notes), /reads environment variables/);
  const created = await call('set_workspace_code', {
    kind: 'function',
    id,
    content,
    name: 'IT filter',
    description: 'test',
    base_hash: preview.base_hash
  });
  assert.equal(created.isError, false, created.text);
  await raw('POST', `/api/v1/functions/id/${id}/valves/update`, {
    priority: 1,
    upstream_token: 'canary-valve-secret'
  });
  const item = (await call('get_workspace_item', { kind: 'function', id })).json();
  assert.equal(item.valves.upstream_token, '<redacted>');
  assert.equal(item.valves_schema.upstream_token.default, '<redacted>');
  const valves = await previewAndWrite(
    { target: 'valves', kind: 'function', id, changes: { priority: 5 } },
    'set_workspace_valves',
    { kind: 'function', id, changes: { priority: 5 } }
  );
  assert.equal(valves.isError, false, valves.text);
  assert.deepEqual(await raw('GET', `/api/v1/functions/id/${id}/valves`), {
    priority: 5,
    upstream_token: 'canary-valve-secret'
  });
  const activated = await previewAndWrite(
    { target: 'workspace', kind: 'function', id, changes: { is_active: true } },
    'update_workspace_item',
    { kind: 'function', id, changes: { is_active: true } }
  );
  assert.equal(activated.isError, false, activated.text);
  assert.equal((await raw('GET', `/api/v1/functions/id/${id}`)).is_active, true);
  assert.equal((await call('delete_workspace_item', { kind: 'function', id })).isError, false);
});

test('groups and users', async () => {
  const user = await raw('POST', '/api/v1/auths/add', {
    name: 'Second',
    email: `second-${RUN}@example.test`,
    password: 'Integration-Test-2',
    role: 'user'
  });
  const group = (
    await call('create_group', {
      name: `it-group-${RUN}`,
      description: 'test',
      user_ids: [user.id]
    })
  ).json();
  const changes = { permissions: { features: { api_keys: true } } };
  assert.equal(
    (
      await previewAndWrite({ target: 'group', id: group.id, changes }, 'update_group', {
        id: group.id,
        changes
      })
    ).isError,
    false
  );
  const detail = (await call('get_group', { id: group.id })).json();
  assert.equal(detail.state.permissions.features.api_keys, true);
  assert.deepEqual(detail.state.user_ids, [user.id]);
  assert.equal(
    (
      await previewAndWrite(
        { target: 'user', id: user.id, changes: { role: 'pending' } },
        'update_user',
        { id: user.id, changes: { role: 'pending' } }
      )
    ).isError,
    false
  );
  assert.equal((await call('get_user', { id: user.id })).json().role, 'pending');
  assert.equal((await call('delete_group', { id: group.id })).isError, false);
  assert.equal((await call('delete_user', { id: user.id })).isError, false);
});

test('knowledge base create, update, delete', async () => {
  const created = (
    await call('create_workspace_item', {
      kind: 'knowledge',
      spec: { name: 'IT kb', description: 'test' }
    })
  ).json();
  const changes = { description: 'updated' };
  assert.equal(
    (
      await previewAndWrite(
        { target: 'workspace', kind: 'knowledge', id: created.id, changes },
        'update_workspace_item',
        { kind: 'knowledge', id: created.id, changes }
      )
    ).isError,
    false
  );
  assert.equal(
    (await call('get_workspace_item', { kind: 'knowledge', id: created.id })).json().state
      .description,
    'updated'
  );
  assert.equal(
    (await call('delete_workspace_item', { kind: 'knowledge', id: created.id })).isError,
    false
  );
});
