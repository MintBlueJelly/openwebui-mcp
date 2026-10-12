import * as z from 'zod';
import { DOMAIN_NAMES, DOMAINS, SUPPORTED_VERSIONS } from '../domains.ts';
import { errorMessage, OwuiHttpError, ToolError } from '../errors.ts';
import { preview } from '../plan.ts';
import { redact } from '../redact.ts';
import { type Context, defineTool, READ } from '../registry.ts';
import { asArray, asRecord, type JsonObject } from '../values.ts';
import { planGroup, planUser } from './people.ts';
import { domainArg, planConfig, planSettings } from './settings.ts';
import { kindArg, planCode, planValves, planWorkspace } from './workspace/index.ts';

const MODELS_SHOWN = 100;

// A failed request stays visible as its { error } instead of vanishing from the counts.
function count(value: unknown): number | { error: unknown } | undefined {
  if (Array.isArray(value)) return value.length;
  const record = asRecord(value);
  if ('error' in record) return { error: record.error };
  if (typeof record.total === 'number') return record.total;
  if (Array.isArray(record.data)) return record.data.length;
  return undefined;
}

// The keys that answer "how is this instance set up" at a glance; get_config has the rest.
const HIGHLIGHTS = [
  'webui.url',
  'openai.enable',
  'openai.api_base_urls',
  'ollama.enable',
  'ollama.base_urls',
  'ui.default_models',
  'task.model.default',
  'task.model.external',
  'rag.content_extraction_engine',
  'rag.embedding_engine',
  'rag.embedding_model',
  'rag.enable_hybrid_search',
  'rag.reranking_engine',
  'rag.reranking_model',
  'rag.top_k',
  'rag.top_k_reranker',
  'rag.chunk_size',
  'rag.chunk_overlap',
  'web.search.enable',
  'web.search.engine',
  'web.loader.engine',
  'code_execution.enable',
  'code_execution.engine',
  'code_interpreter.enable',
  'code_interpreter.engine',
  'image_generation.enable',
  'image_generation.engine',
  'audio.stt.engine',
  'audio.tts.engine',
  'chat.tool_permissions.enable',
  'chat.tool_search.enable',
  'chat.context_compaction.enable',
  'ui.enable_signup',
  'ui.default_user_role',
  'auth.enable_api_keys',
  'oauth.enable'
];

async function settled<T>(promise: Promise<T>): Promise<T | { error: string }> {
  try {
    return await promise;
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

function weekAgo(): number {
  return Math.floor(Date.now() / 1000) - 7 * 86_400;
}

async function storedConnection(
  ctx: Context,
  kind: 'openai' | 'ollama' | 'tool_server',
  url: string,
  path?: string
) {
  if (kind === 'tool_server') {
    const response = asRecord(await ctx.owui.get('/api/v1/configs/tool_servers'));
    const all = asArray(response.TOOL_SERVER_CONNECTIONS).map(asRecord);
    const found = all.find(item => item.url === url && (path === undefined || item.path === path));
    if (found === undefined) {
      throw new ToolError(`no tool server with url ${url}${path ? ` and path ${path}` : ''}`);
    }
    return found;
  }
  const raw = asRecord(await ctx.owui.get(`/${kind}/config`));
  const urls = asArray(kind === 'openai' ? raw.OPENAI_API_BASE_URLS : raw.OLLAMA_BASE_URLS);
  const index = urls.indexOf(url);
  if (index < 0) throw new ToolError(`no ${kind} connection with url ${url}`);
  const configs = asRecord(kind === 'openai' ? raw.OPENAI_API_CONFIGS : raw.OLLAMA_API_CONFIGS);
  const config = asRecord(configs[String(index)]);
  const key = kind === 'openai' ? (asArray(raw.OPENAI_API_KEYS)[index] ?? '') : (config.key ?? '');
  return { url, key, config };
}

export const overviewTools = [
  defineTool({
    name: 'get_overview',
    title: 'Get overview',
    description:
      "Start here. The instance's version (and whether this server supports it), whether the API key works, counts of users, groups, models, prompts, tools, functions, skills and knowledge bases, the key settings at a glance, last week's usage totals, and the settings domains get_settings can read, with what each covers.",
    input: z.object({}),
    annotations: READ,
    run: async (_args, ctx) => {
      // Not settled: if Open WebUI cannot be reached, the overview must fail, not report counts
      // of errors.
      const version = await ctx.owui.version();
      const [
        config,
        users,
        groups,
        models,
        overrides,
        prompts,
        tools,
        functions,
        skills,
        knowledge,
        usage
      ] = await Promise.all([
        settled(ctx.owui.get<JsonObject>('/api/v1/configs/export')),
        settled(ctx.owui.get('/api/v1/users/all')),
        settled(ctx.owui.get('/api/v1/groups/')),
        settled(ctx.owui.get('/api/v1/models/list')),
        settled(ctx.owui.get('/api/v1/models/base')),
        settled(ctx.owui.get('/api/v1/prompts/list')),
        settled(ctx.owui.get('/api/v1/tools/list')),
        settled(ctx.owui.get('/api/v1/functions/list')),
        settled(ctx.owui.get('/api/v1/skills/list')),
        settled(ctx.owui.get('/api/v1/knowledge/search')),
        settled(ctx.owui.get('/api/v1/analytics/summary', { start_date: weekAgo() }))
      ]);
      const stored = asRecord(config);
      return {
        open_webui: {
          version,
          support: SUPPORTED_VERSIONS.includes(version)
            ? 'supported'
            : `unsupported: this server supports ${SUPPORTED_VERSIONS.join(', ')}, and every tool except get_overview refuses to run`,
          ...(ctx.owui.allowsUnsupportedVersion
            ? {
                version_override:
                  'OPENWEBUI_ALLOW_UNSUPPORTED_VERSION is set: every tool runs on any version'
              }
            : {}),
          // The export needs an admin key: its failure is the clearest sign of a wrong key.
          access:
            'error' in stored
              ? `the API key cannot read the configuration: ${String(stored.error)}`
              : 'ok',
          ...('auth.api_key.endpoint_restrictions' in stored
            ? {
                api_key_endpoint_restrictions:
                  stored['auth.api_key.endpoint_restrictions'] === true
                    ? 'on'
                    : 'off: the key can call every Open WebUI endpoint its role allows'
              }
            : {})
        },
        counts: {
          users: count(users),
          groups: count(groups),
          models: { custom: count(models), provider_overrides: count(overrides) },
          prompts: count(prompts),
          tools: count(tools),
          functions: Array.isArray(functions)
            ? {
                total: functions.length,
                active: functions.filter(fn => asRecord(fn).is_active).length
              }
            : functions,
          skills: count(skills),
          knowledge_bases: count(knowledge),
          tool_servers: count(stored['tool_server.connections'])
        },
        settings: redact(
          Object.fromEntries(HIGHLIGHTS.filter(key => key in stored).map(key => [key, stored[key]]))
        ),
        usage_last_7_days: usage,
        settings_domains: Object.fromEntries(
          DOMAIN_NAMES.map(name => [name, DOMAINS[name]?.description ?? ''])
        )
      };
    }
  }),
  defineTool({
    name: 'check_connection',
    title: 'Check connection',
    description:
      "Test a stored connection from Open WebUI with the key Open WebUI holds for it: an OpenAI-compatible or Ollama endpoint (lists the models it offers) or a tool server (lists its tools). Identify it by the url shown in get_settings. Connections that authenticate with the caller's own session or OAuth token, or forward cookies, are not checked: Open WebUI would send this server's credential to them. Remote error text is not relayed.",
    input: z.object({
      kind: z.enum(['openai', 'ollama', 'tool_server']),
      url: z.string(),
      path: z.string().optional().describe('Tool servers only, when several share a url')
    }),
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: async ({ kind, url, path }, ctx) => {
      const connection = await storedConnection(ctx, kind, url, path);
      // For session and OAuth auth types Open WebUI's verify authenticates with the caller's own
      // credential — here the server's admin key — and sends it to the connection's URL.
      const authType = String(
        (kind === 'tool_server' ? connection.auth_type : asRecord(connection.config).auth_type) ??
          'bearer'
      );
      if (!['bearer', 'none', ''].includes(authType) || connection.forward_cookies === true) {
        throw new ToolError(
          `not checked: ${url} uses auth_type "${authType}"${connection.forward_cookies === true ? ' with cookie forwarding' : ''}, so Open WebUI would authenticate the check with this server's own credential`
        );
      }
      const verifyPath =
        kind === 'tool_server' ? '/api/v1/configs/tool_servers/verify' : `/${kind}/verify`;
      let result: JsonObject;
      try {
        result = asRecord(
          await ctx.owui.post(verifyPath, connection, undefined, { opaqueErrors: true })
        );
      } catch (error) {
        if (error instanceof OwuiHttpError) return { ok: false, url, status: error.status };
        throw error;
      }
      if (kind === 'tool_server') {
        const specs = asArray(result.specs);
        return {
          ok: true,
          url,
          ...(specs.length
            ? { tools: specs.map(spec => asRecord(spec).name ?? asRecord(spec).id) }
            : {}),
          ...(result.oauth_server_metadata ? { oauth: 'authorization server metadata found' } : {})
        };
      }
      if (kind === 'ollama') return { ok: true, url, version: result.version };
      const data = asArray(result.data).map(asRecord);
      return {
        ok: true,
        url,
        model_count: data.length,
        models: data.slice(0, MODELS_SHOWN).map(model => model.id)
      };
    }
  }),
  defineTool({
    name: 'preview_change',
    title: 'Preview change',
    description:
      "Dry run, required before every update: shows exactly what a change would do (the changed paths with before/after, secrets redacted, long text as the changed lines) and returns the base_hash the write needs; the write refuses if the state changed in between or its arguments differ from the preview's. target → write tool: config → set_config; settings (+domain) → update_settings; workspace (+kind, id) → update_workspace_item; code (+kind tool|function, id, changes {content, name, description}) → set_workspace_code; valves (+kind tool|function, id) → set_workspace_valves; group (+id, add/remove_user_ids) → update_group; user (+id) → update_user.",
    input: z.object({
      target: z.enum(['config', 'settings', 'workspace', 'code', 'valves', 'group', 'user']),
      domain: domainArg.optional(),
      kind: kindArg.optional(),
      id: z.string().optional(),
      changes: z.record(z.string(), z.unknown()).default({}),
      add_user_ids: z.array(z.string()).optional(),
      remove_user_ids: z.array(z.string()).optional()
    }),
    annotations: READ,
    run: async (
      { target, domain, kind, id, changes, add_user_ids: add, remove_user_ids: remove },
      ctx
    ) => {
      const need = <T>(value: T | undefined, name: string): T => {
        if (value === undefined) throw new ToolError(`target "${target}" needs ${name}`);
        return value;
      };
      switch (target) {
        case 'config':
          return preview(await planConfig(ctx, changes));
        case 'settings':
          return preview(await planSettings(ctx, need(domain, 'domain'), changes));
        case 'workspace':
          return preview(await planWorkspace(ctx, need(kind, 'kind'), need(id, 'id'), changes));
        case 'code':
          return preview(await planCode(ctx, need(kind, 'kind'), need(id, 'id'), changes));
        case 'valves':
          return preview(await planValves(ctx, need(kind, 'kind'), need(id, 'id'), changes));
        case 'group':
          return preview(await planGroup(ctx, need(id, 'id'), changes, add, remove));
        case 'user':
          return preview(await planUser(ctx, need(id, 'id'), changes));
      }
    }
  })
];
