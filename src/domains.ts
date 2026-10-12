// Everything in this file is checked against one Open WebUI release. Supporting a new release
// means reading its router diff against every entry here, then adding it to SUPPORTED_VERSIONS.
import { equal } from './merge.ts';
import { asArray, asRecord, type JsonObject, omit } from './values.ts';

export const SUPPORTED_VERSIONS = ['0.12.0'];

type Method = 'GET' | 'POST' | 'DELETE';

const ID = '[^/]+';

/**
 * Every route this server may call. Deliberately absent: anything returning chat or message
 * content (/api/v1/chats/*, /analytics/messages, /analytics/models/{id}/chats,
 * /evaluations/feedback/{id} and /feedbacks/all/export carry `snapshot`, /knowledge/{id}/export),
 * decrypted OAuth sessions, full user records (/api/v1/users/ and /users/{id} carry settings and
 * oauth), files, memories, notes, channels, folders, the caller's own API key, and the bulk /sync
 * and /delete/all routes. Each method's list is sorted by compiled pattern (a unit test checks).
 */
export const ALLOWED_ROUTES: Array<[Method, RegExp]> = [
  ...[
    '/(openai|ollama)/config',
    '/api/models/base',
    '/api/usage',
    '/api/v1/(audio|images|tasks|evaluations|chats)/config',
    `/api/v1/(prompts|tools|functions|skills)/id/${ID}`,
    `/api/v1/(prompts|tools|functions|skills)/id/${ID}/history(/diff|/${ID})?`,
    '/api/v1/(prompts|tools|functions|skills)/list',
    `/api/v1/(tools|functions)/id/${ID}/valves(/spec)?`,
    '/api/v1/analytics/(summary|tokens|users|daily|models)',
    '/api/v1/analytics/models/.+/overview',
    '/api/v1/auths/admin/config(/ldap|/ldap/server|/oauth)?',
    '/api/v1/configs/(connections|tool_servers|terminal_servers|code_execution|models|subagents|banners)',
    '/api/v1/configs/export',
    '/api/v1/configs/namespace/ui',
    '/api/v1/evaluations/(leaderboard|feedbacks/list)',
    '/api/v1/evaluations/leaderboard/.+/history',
    '/api/v1/groups/',
    `/api/v1/groups/id/${ID}/(members|export|preview)`,
    `/api/v1/knowledge/(?!search/)${ID}(/files)?`,
    '/api/v1/knowledge/search',
    '/api/v1/models/(list|base)',
    '/api/v1/models/model',
    `/api/v1/models/model/history(/${ID})?`,
    '/api/v1/retrieval/(config|embedding)',
    // /users/user/info is the caller's own info record, not a user id.
    `/api/v1/users/(?!user/)${ID}/(info|preview)`,
    '/api/v1/users/(all|search)',
    '/api/v1/users/default/permissions',
    '/api/version'
  ].map(path => ['GET', path] as const),
  ...[
    '/(openai|ollama)/(config/update|verify)',
    '/api/v1/(audio|images|tasks)/config/update',
    '/api/v1/(evaluations|chats)/config',
    '/api/v1/(models|prompts|tools|functions|skills|knowledge)/create',
    '/api/v1/auths/admin/config',
    '/api/v1/configs/(connections|tool_servers|terminal_servers|code_execution|models|subagents|suggestions|banners)',
    '/api/v1/configs/import',
    '/api/v1/configs/tool_servers/verify',
    `/api/v1/functions/id/${ID}/(update|toggle|toggle/global|valves/update|update/version)`,
    '/api/v1/groups/create',
    `/api/v1/groups/id/${ID}/(update|users/add|users/remove)`,
    '/api/v1/knowledge/(reindex|metadata/reindex)',
    `/api/v1/knowledge/${ID}/update`,
    '/api/v1/models/model/(update|delete|update/version)',
    `/api/v1/prompts/id/${ID}/(update|toggle|update/version)`,
    '/api/v1/retrieval/(config|embedding)/update',
    `/api/v1/skills/id/${ID}/(update|update/version)`,
    `/api/v1/tools/id/${ID}/(update|valves/update|update/version)`,
    `/api/v1/users/${ID}/update`,
    '/api/v1/users/default/permissions'
  ].map(path => ['POST', path] as const),
  ...[
    `/api/v1/(prompts|tools|functions|skills)/id/${ID}/delete`,
    `/api/v1/groups/id/${ID}/delete`,
    `/api/v1/knowledge/${ID}/delete`,
    `/api/v1/users/${ID}`
  ].map(path => ['DELETE', path] as const)
].map(([method, path]) => [method, new RegExp(`^${path}$`)]);

/** Query parameters that would pull content or secrets into a response that is otherwise clean. */
export const FORBIDDEN_QUERY = new Set(['include_content', 'include_valves']);

// The instance's authentication surface stays with the operator: these change who can sign in or
// how, and a mistake locks people out or opens the instance.
// Sorted by pattern (a unit test checks).
export const PROTECTED_KEYS = [
  /^auth\.api_key\./,
  /^auth\.enable_api_keys$/,
  /^auth\.jwt_expiry$/,
  /^auth\.mfa\./,
  /^ldap\./,
  /^oauth\./,
  /^ui\.default_group_id$/,
  /^ui\.default_user_role$/,
  /^ui\.enable_login_form$/,
  /^ui\.enable_password_change_form$/,
  /^ui\.enable_signup$/,
  // The OAuth redirect base: changing it reroutes sign-in and tool-server OAuth callbacks.
  /^webui\.url$/
];

export function isProtectedKey(key: string): boolean {
  return PROTECTED_KEYS.some(pattern => pattern.test(key));
}

// A raw /configs/import write skips the in-memory side effects of the dedicated endpoint (model
// cache clear, embedding and reranker reload, tool-server OAuth registration), so these keys are
// refused there and must go through update_settings. First match wins.
const SIDE_EFFECT_KEYS: Array<[RegExp, string]> = [
  [/^openai\./, 'openai'],
  [/^ollama\./, 'ollama'],
  [/^tool_server\./, 'tool_servers'],
  [/^terminal_server\./, 'terminal_servers'],
  [/^rag\.(embedding_|enable_async_embedding|openai\.|ollama\.|azure_openai\.)/, 'embedding'],
  [/^rag\.(reranking_|external_reranker_|enable_hybrid_search$)/, 'retrieval'],
  [/^image_generation\.(model|engine)$/, 'images'],
  [/^audio\.stt\.(engine|whisper_model)$/, 'audio']
];

export function sideEffectDomain(key: string): string | undefined {
  return SIDE_EFFECT_KEYS.find(([pattern]) => pattern.test(key))?.[1];
}

export interface Domain {
  description: string;
  /** Top-level state fields a write may not change; they control sign-in. */
  protectedFields?: string[];
  /** Notes the agent sees with every read and preview of this domain. */
  notes?: string[];
  read: Array<{ path: string }>;
  /** Turns the GET response(s) into the state the agent reads and patches. */
  toState?: (responses: unknown[]) => JsonObject;
  /** Absent: the domain is read-only. Otherwise, the requests that write `state`. */
  write?: (state: JsonObject, previous: JsonObject) => Array<{ path: string; body: unknown }>;
}

function first(responses: unknown[]): JsonObject {
  return omit(responses[0], ['status']);
}

function single(
  path: string,
  writePath = path,
  extra?: Partial<Domain>
): Pick<Domain, 'read' | 'write' | 'toState'> & Partial<Domain> {
  return {
    read: [{ path }],
    toState: first,
    write: state => [{ path: writePath, body: state }],
    ...extra
  };
}

// Open WebUI keeps OpenAI connections as three parallel structures (URL list, key list, configs
// keyed by the string index). The agent sees one list of {url, key, config}, so reordering or
// removing a connection cannot misalign keys, and secrets are restored by URL. Instances upgraded
// from older releases may still key a config by URL, which Open WebUI reads as a fallback; the
// write stores it under the index.
function openaiState(responses: unknown[]): JsonObject {
  const raw = asRecord(responses[0]);
  const urls = asArray(raw.OPENAI_API_BASE_URLS);
  const keys = asArray(raw.OPENAI_API_KEYS);
  const configs = asRecord(raw.OPENAI_API_CONFIGS);
  return {
    ENABLE_OPENAI_API: raw.ENABLE_OPENAI_API ?? null,
    connections: urls.map((url, index) => ({
      url,
      key: keys[index] ?? '',
      config: configs[String(index)] ?? configs[String(url)] ?? {}
    }))
  };
}

function ollamaState(responses: unknown[]): JsonObject {
  const raw = asRecord(responses[0]);
  const urls = asArray(raw.OLLAMA_BASE_URLS);
  const configs = asRecord(raw.OLLAMA_API_CONFIGS);
  return {
    ENABLE_OLLAMA_API: raw.ENABLE_OLLAMA_API ?? null,
    connections: urls.map((url, index) => ({
      url,
      config: configs[String(index)] ?? configs[String(url)] ?? {}
    }))
  };
}

const FORWARDING_NOTE =
  "auth_type session or system_oauth (and forward_cookies) make Open WebUI send each user's own session or OAuth token (or cookies) to the URL on every use; this server refuses to point such a connection at a new host.";

function connectionList(state: JsonObject): JsonObject[] {
  return asArray(state.connections).map(asRecord);
}

// An empty config is left out rather than stored as {}, which is how Open WebUI itself keeps it.
function indexedConfigs(connections: JsonObject[]): JsonObject {
  return Object.fromEntries(
    connections
      .map((item, index) => [String(index), item.config] as const)
      .filter(([, config]) => Object.keys(asRecord(config)).length > 0)
  );
}

export const DOMAINS: Record<string, Domain> = {
  openai: {
    description:
      'OpenAI-compatible model connections: [{url, key, config}] (config: enable, prefix_id, model_ids, tags, connection_type, …)',
    notes: [
      "Writing clears Open WebUI's model cache; the model list rebuilds on next use.",
      `config.${FORWARDING_NOTE}`
    ],
    read: [{ path: '/openai/config' }],
    toState: openaiState,
    write: state => {
      const connections = connectionList(state);
      return [
        {
          path: '/openai/config/update',
          body: {
            ENABLE_OPENAI_API: state.ENABLE_OPENAI_API,
            OPENAI_API_BASE_URLS: connections.map(item => item.url),
            OPENAI_API_KEYS: connections.map(item => item.key ?? ''),
            OPENAI_API_CONFIGS: indexedConfigs(connections)
          }
        }
      ];
    }
  },
  ollama: {
    description: 'Ollama connections: [{url, config}] (config.key holds the key)',
    notes: ["Writing clears Open WebUI's model cache."],
    read: [{ path: '/ollama/config' }],
    toState: ollamaState,
    write: state => {
      const connections = connectionList(state);
      return [
        {
          path: '/ollama/config/update',
          body: {
            ENABLE_OLLAMA_API: state.ENABLE_OLLAMA_API,
            OLLAMA_BASE_URLS: connections.map(item => item.url),
            OLLAMA_API_CONFIGS: indexedConfigs(connections)
          }
        }
      ];
    }
  },
  connections: {
    description: 'Direct connections, direct integrations and the base-model cache toggle',
    ...single('/api/v1/configs/connections')
  },
  tool_servers: {
    description:
      'Global tool servers (OpenAPI and MCP): TOOL_SERVER_CONNECTIONS [{url, path, type, auth_type, key, headers, config, info}]',
    notes: [
      'The list is replaced whole; keep `info` as read — Open WebUI stores OAuth client registration there.',
      FORWARDING_NOTE
    ],
    ...single('/api/v1/configs/tool_servers')
  },
  terminal_servers: {
    description:
      'Terminal servers: TERMINAL_SERVER_CONNECTIONS [{id, name, enabled, url, path, key, auth_type, config, …}]',
    notes: [FORWARDING_NOTE],
    ...single('/api/v1/configs/terminal_servers')
  },
  code_execution: {
    description:
      'Code execution and code interpreter engines (pyodide/jupyter), Jupyter connection and prompt template',
    ...single('/api/v1/configs/code_execution')
  },
  models_defaults: {
    description:
      'Default and pinned models (comma strings), model order, default model metadata and params',
    ...single('/api/v1/configs/models')
  },
  subagents: {
    description: 'Subagent limits and system prompt',
    ...single('/api/v1/configs/subagents')
  },
  suggestions: {
    description:
      'Prompt suggestions on the new-chat screen: {suggestions: [{title: [str, str], content}], i18n}',
    read: [{ path: '/api/v1/configs/namespace/ui' }],
    toState: responses => {
      const ui = asRecord(responses[0]);
      // null means "use the built-in suggestions"; writing [] would remove them.
      return {
        suggestions: ui['ui.prompt_suggestions'] ?? null,
        i18n: ui['ui.prompt_suggestions_i18n'] ?? {}
      };
    },
    write: state => [{ path: '/api/v1/configs/suggestions', body: state }]
  },
  banners: {
    description:
      'UI banners: {banners: [{id, type, title, content, dismissible, timestamp, i18n}]}',
    read: [{ path: '/api/v1/configs/banners' }],
    toState: responses => ({ banners: asArray(responses[0]) }),
    write: state => [{ path: '/api/v1/configs/banners', body: state }]
  },
  retrieval: {
    description:
      'RAG and web search: content extraction, chunking, hybrid search and reranking, top-k, template, file limits, and `web` (search engine, loader, per-engine settings)',
    notes: [
      'Every write reloads the reranker while hybrid search is on; if the reload fails, Open WebUI silently turns hybrid search off — the write result reports it.',
      'Changing chunking or extraction only affects documents processed afterwards; use reindex_knowledge for existing ones.',
      'Open WebUI ignores null for top-level fields here, so a field cannot be cleared to null.'
    ],
    read: [{ path: '/api/v1/retrieval/config' }],
    toState: first,
    // Upstream applies this form as a patch, so only changed fields are sent: a full form would
    // overwrite anything another admin changed since the read.
    write: (state, previous) => {
      const body: JsonObject = {};
      for (const [key, value] of Object.entries(state)) {
        if (key !== 'web' && !equal(value, previous[key])) body[key] = value;
      }
      const web = asRecord(state.web);
      const previousWeb = asRecord(previous.web);
      const webChanges = Object.fromEntries(
        Object.entries(web).filter(([key, value]) => !equal(value, previousWeb[key]))
      );
      if (Object.keys(webChanges).length) body.web = webChanges;
      return [{ path: '/api/v1/retrieval/config/update', body }];
    }
  },
  embedding: {
    description:
      'Embedding engine and model, batch size, concurrency, and the provider connection (openai_config / ollama_config / azure_openai_config: {url, key})',
    notes: [
      'Writing reloads the embedding model. Existing knowledge stays embedded with the old model until reindex_knowledge(scope="all").'
    ],
    ...single('/api/v1/retrieval/embedding', '/api/v1/retrieval/embedding/update')
  },
  audio: {
    description: 'Speech-to-text, text-to-speech and realtime voice: {stt, tts, realtime}',
    ...single('/api/v1/audio/config', '/api/v1/audio/config/update')
  },
  images: {
    description: 'Image generation and editing engines, models, sizes and provider connections',
    read: [{ path: '/api/v1/images/config' }],
    toState: responses => omit(responses[0], ['USER_PERMISSIONS']),
    write: state => [{ path: '/api/v1/images/config/update', body: state }]
  },
  tasks: {
    description:
      'Task model and background tasks: title, tags, follow-up, autocomplete, query generation, and their prompt templates',
    ...single('/api/v1/tasks/config', '/api/v1/tasks/config/update')
  },
  evaluations: {
    description: 'Arena models for blind evaluation',
    ...single('/api/v1/evaluations/config')
  },
  chats: {
    description: 'Context compaction, tool permissions and tool search for chats',
    notes: [
      'A stored null CONTEXT_COMPACTION_TOKEN_CAP ("follow the threshold") reads as the threshold and is stored as that number on the first write — the Open WebUI admin UI does the same.'
    ],
    ...single('/api/v1/chats/config')
  },
  auth: {
    description:
      'General admin settings: feature toggles (channels, notes, folders, memories, automations, calendar, community sharing, message rating, user webhooks/status), pending-user overlay, watermark, admin contact. Sign-in fields (WEBUI_URL, signup, login form, default role and group, JWT expiry, API keys, MFA) are read-only here.',
    protectedFields: [
      'API_KEYS_ALLOWED_ENDPOINTS',
      'DEFAULT_GROUP_ID',
      'DEFAULT_USER_ROLE',
      'ENABLE_API_KEYS',
      'ENABLE_API_KEYS_ENDPOINT_RESTRICTIONS',
      'ENABLE_LOGIN_FORM',
      'ENABLE_MFA',
      'ENABLE_SIGNUP',
      'JWT_EXPIRES_IN',
      'MFA_ALLOW_OAUTH_BYPASS',
      'MFA_ALLOW_TRUSTED_HEADER_BYPASS',
      'WEBUI_URL'
    ],
    read: [{ path: '/api/v1/auths/admin/config' }],
    toState: first,
    // The endpoint skips MFA fields, ENABLE_LOGIN_FORM and I18N when absent, and MFA changes
    // need a browser session — leaving them out keeps them exactly as stored.
    write: state => {
      const body = omit(state, ['sessions_revoked', 'ENABLE_LOGIN_FORM']);
      for (const key of Object.keys(body)) {
        if (key === 'ENABLE_MFA' || key.startsWith('MFA_')) delete body[key];
      }
      if (body.I18N === null) delete body.I18N;
      return [{ path: '/api/v1/auths/admin/config', body }];
    }
  },
  ldap: {
    description:
      'LDAP sign-in (read-only here: sign-in configuration stays with the operator): {ENABLE_LDAP, server: {label, host, port, app_dn, app_dn_password, search_base, …}}',
    read: [
      { path: '/api/v1/auths/admin/config/ldap' },
      { path: '/api/v1/auths/admin/config/ldap/server' }
    ],
    toState: responses => ({
      ENABLE_LDAP: asRecord(responses[0]).ENABLE_LDAP ?? null,
      server: responses[1] ?? {}
    })
  },
  oauth: {
    description:
      'OAuth/OIDC sign-in (read-only here: the deployment sets it through the environment)',
    read: [{ path: '/api/v1/auths/admin/config/oauth' }],
    toState: first
  },
  default_permissions: {
    description:
      'Default user permissions: {workspace, sharing, access_grants, chat, features, settings}. Groups can only add to these.',
    ...single('/api/v1/users/default/permissions')
  }
};

// z.enum needs a non-empty tuple, and DOMAINS is a non-empty literal.
export const DOMAIN_NAMES = Object.keys(DOMAINS) as [string, ...string[]];
