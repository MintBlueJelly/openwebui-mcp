import * as z from 'zod';
import { encodeSegment } from '../../client.ts';
import { ToolError } from '../../errors.ts';
import { equal } from '../../merge.ts';
import { runSteps, type Step } from '../../plan.ts';
import type { Context } from '../../registry.ts';
import { asArray, asRecord, type JsonObject, omit } from '../../values.ts';

export const KINDS = ['model', 'prompt', 'tool', 'function', 'skill', 'knowledge'] as const;
export type Kind = (typeof KINDS)[number];
export const kindArg = z
  .enum(KINDS)
  .describe(
    'model (custom model / preset, or an admin override of a provider model), prompt, tool (workspace Python tool), function (pipe/filter/action), skill, knowledge (knowledge base)'
  );

export const CODE_KINDS = new Set<Kind>(['tool', 'function']);

// Stable, comparable form of Open WebUI's access grants; a list replaces all grants on write.
function grants(value: unknown): JsonObject[] {
  return asArray(value)
    .map(asRecord)
    .map(grant => ({
      principal_type: grant.principal_type,
      principal_id: grant.principal_id,
      permission: grant.permission
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function changedGrants(next: JsonObject, prev: JsonObject): JsonObject {
  return equal(next.access_grants, prev.access_grants) ? {} : { access_grants: next.access_grants };
}

interface Adapter {
  get: (ctx: Context, id: string) => Promise<JsonObject>;
  state: (raw: JsonObject) => JsonObject;
  update: (
    ctx: Context,
    id: string,
    next: JsonObject,
    prev: JsonObject,
    raw: JsonObject
  ) => Promise<void>;
  create: (ctx: Context, spec: JsonObject) => Promise<unknown>;
  remove: (ctx: Context, id: string) => Promise<unknown>;
  history?: {
    list: (ctx: Context, id: string, page: number) => Promise<unknown>;
    entry: (ctx: Context, id: string, versionId: string) => Promise<unknown>;
    diff?: (ctx: Context, id: string, from: string, to: string) => Promise<unknown>;
    rollback: (ctx: Context, id: string, versionId: string, raw: JsonObject) => Promise<unknown>;
  };
}

// Ids for models go in the query string: they may contain '/'.
const modelAdapter: Adapter = {
  get: (ctx, id) => ctx.owui.get('/api/v1/models/model', { id }),
  // Image and avatar fields are left out: the update keeps them when absent, and they can be
  // large data URIs. chat_variables_schema is computed by Open WebUI on read.
  state: raw => ({
    name: raw.name,
    base_model_id: raw.base_model_id ?? null,
    is_active: raw.is_active,
    meta: omit(raw.meta, [
      'profile_image_url',
      'background_image_url',
      'voice_avatar',
      'chat_variables_schema'
    ]),
    params: asRecord(raw.params),
    access_grants: grants(raw.access_grants)
  }),
  update: async (ctx, id, next, prev) => {
    await ctx.owui.post('/api/v1/models/model/update', {
      id,
      base_model_id: next.base_model_id,
      name: next.name,
      meta: next.meta,
      params: next.params,
      is_active: next.is_active,
      ...changedGrants(next, prev)
    });
  },
  create: (ctx, spec) => ctx.owui.post('/api/v1/models/create', { meta: {}, params: {}, ...spec }),
  remove: (ctx, id) => ctx.owui.post('/api/v1/models/model/delete', { id }),
  history: {
    list: (ctx, id, page) => ctx.owui.get('/api/v1/models/model/history', { id, page }),
    entry: (ctx, id, versionId) =>
      ctx.owui.get(`/api/v1/models/model/history/${encodeSegment(versionId)}`, { id }),
    rollback: (ctx, id, versionId) =>
      ctx.owui.post('/api/v1/models/model/update/version', { version_id: versionId }, { id })
  }
};

const promptAdapter: Adapter = {
  get: (ctx, id) => ctx.owui.get(`/api/v1/prompts/id/${encodeSegment(id)}`),
  state: raw => ({
    command: raw.command,
    name: raw.name,
    content: raw.content,
    data: raw.data ?? null,
    meta: raw.meta ?? null,
    tags: raw.tags ?? [],
    is_active: raw.is_active ?? true,
    access_grants: grants(raw.access_grants)
  }),
  update: async (ctx, id, next, prev) => {
    const base = `/api/v1/prompts/id/${encodeSegment(id)}`;
    const { is_active: _active, access_grants: _grants, ...form } = next;
    const steps: Step[] = [
      [
        'update',
        () =>
          ctx.owui.post(`${base}/update`, {
            ...form,
            is_production: true,
            ...changedGrants(next, prev)
          })
      ]
    ];
    if (next.is_active !== prev.is_active) {
      steps.push(['toggle is_active', () => ctx.owui.post(`${base}/toggle`)]);
    }
    await runSteps(steps);
  },
  create: (ctx, spec) => ctx.owui.post('/api/v1/prompts/create', spec),
  remove: (ctx, id) => ctx.owui.delete(`/api/v1/prompts/id/${encodeSegment(id)}/delete`),
  history: {
    // Prompt history pages are 0-based, unlike the other resources.
    list: async (ctx, id, page) => {
      const entries = await ctx.owui.get(`/api/v1/prompts/id/${encodeSegment(id)}/history`, {
        page: page - 1
      });
      return asArray(entries).map(entry => omit(entry, ['snapshot']));
    },
    entry: (ctx, id, versionId) =>
      ctx.owui.get(`/api/v1/prompts/id/${encodeSegment(id)}/history/${encodeSegment(versionId)}`),
    diff: (ctx, id, from, to) =>
      ctx.owui.get(`/api/v1/prompts/id/${encodeSegment(id)}/history/diff`, {
        from_id: from,
        to_id: to
      }),
    rollback: (ctx, id, versionId) =>
      ctx.owui.post(`/api/v1/prompts/id/${encodeSegment(id)}/update/version`, {
        version_id: versionId
      })
  }
};

function pluginHistory(base: (id: string) => string): NonNullable<Adapter['history']> {
  return {
    list: (ctx, id, page) => ctx.owui.get(`${base(id)}/history`, { page }),
    entry: (ctx, id, versionId) => ctx.owui.get(`${base(id)}/history/${encodeSegment(versionId)}`),
    diff: (ctx, id, from, to) =>
      ctx.owui.get(`${base(id)}/history/diff`, { from_id: from, to_id: to }),
    rollback: (ctx, id, versionId) =>
      ctx.owui.post(`${base(id)}/update/version`, { version_id: versionId })
  };
}

export function source(kind: Kind, id: string, raw: JsonObject): string {
  if (typeof raw.content !== 'string') {
    throw new ToolError(
      `${kind} ${id}: Open WebUI did not return its source to this account, so it cannot be rewritten here`
    );
  }
  return raw.content;
}

// Tools and functions keep their source out of the editable state: replacing code runs it inside
// Open WebUI, so that goes through set_workspace_code and its own preview. The update endpoints
// replace name, content and meta together, so the stored source is sent back unchanged.
export const toolBase = (id: string) => `/api/v1/tools/id/${encodeSegment(id)}`;
const toolAdapter: Adapter = {
  get: (ctx, id) => ctx.owui.get(toolBase(id)),
  // manifest and has_user_valves are recomputed from the source on every save.
  state: raw => ({
    name: raw.name,
    meta: omit(raw.meta, ['manifest', 'has_user_valves']),
    access_grants: grants(raw.access_grants)
  }),
  update: async (ctx, id, next, prev, raw) => {
    await ctx.owui.post(`${toolBase(id)}/update`, {
      id,
      name: next.name,
      content: source('tool', id, raw),
      meta: next.meta,
      ...changedGrants(next, prev)
    });
  },
  create: async () => {
    throw new ToolError('tools are created with set_workspace_code');
  },
  remove: (ctx, id) => ctx.owui.delete(`${toolBase(id)}/delete`),
  history: pluginHistory(toolBase)
};

export const functionBase = (id: string) => `/api/v1/functions/id/${encodeSegment(id)}`;
const functionAdapter: Adapter = {
  get: (ctx, id) => ctx.owui.get(functionBase(id)),
  state: raw => ({
    name: raw.name,
    meta: omit(raw.meta, ['manifest', 'toggle']),
    is_active: raw.is_active,
    is_global: raw.is_global
  }),
  update: async (ctx, id, next, prev, raw) => {
    const steps: Step[] = [];
    if (!equal([next.name, next.meta], [prev.name, prev.meta])) {
      steps.push([
        'update',
        () =>
          ctx.owui.post(`${functionBase(id)}/update`, {
            id,
            name: next.name,
            content: source('function', id, raw),
            meta: next.meta
          })
      ]);
    }
    if (next.is_active !== prev.is_active) {
      steps.push(['toggle is_active', () => ctx.owui.post(`${functionBase(id)}/toggle`)]);
    }
    if (next.is_global !== prev.is_global) {
      steps.push(['toggle is_global', () => ctx.owui.post(`${functionBase(id)}/toggle/global`)]);
    }
    await runSteps(steps);
  },
  create: async () => {
    throw new ToolError('functions are created with set_workspace_code');
  },
  remove: (ctx, id) => ctx.owui.delete(`${functionBase(id)}/delete`),
  history: pluginHistory(functionBase)
};

const skillBase = (id: string) => `/api/v1/skills/id/${encodeSegment(id)}`;
const skillAdapter: Adapter = {
  get: (ctx, id) => ctx.owui.get(skillBase(id)),
  state: raw => ({
    name: raw.name,
    description: raw.description ?? null,
    content: raw.content ?? null,
    meta: raw.meta ?? {},
    is_active: raw.is_active,
    access_grants: grants(raw.access_grants)
  }),
  // The skill update is a patch: only changed fields are sent (id and name are required).
  update: async (ctx, id, next, prev) => {
    const patch: JsonObject = { id, name: next.name };
    for (const key of ['description', 'content', 'meta', 'is_active'] as const) {
      if (!equal(next[key], prev[key])) patch[key] = next[key];
    }
    await ctx.owui.post(`${skillBase(id)}/update`, { ...patch, ...changedGrants(next, prev) });
  },
  create: (ctx, spec) => ctx.owui.post('/api/v1/skills/create', spec),
  remove: (ctx, id) => ctx.owui.delete(`${skillBase(id)}/delete`),
  history: {
    ...pluginHistory(skillBase),
    rollback: (ctx, id, versionId, raw) =>
      ctx.owui.post(`${skillBase(id)}/update/version`, {
        version_id: versionId,
        expected_version_id: raw.version_id
      })
  }
};

export const knowledgeBase = (id: string) => `/api/v1/knowledge/${encodeSegment(id)}`;
const knowledgeAdapter: Adapter = {
  get: (ctx, id) => ctx.owui.get(knowledgeBase(id)),
  state: raw => ({
    name: raw.name,
    description: raw.description,
    access_grants: grants(raw.access_grants)
  }),
  update: async (ctx, id, next, prev) => {
    await ctx.owui.post(`${knowledgeBase(id)}/update`, {
      name: next.name,
      description: next.description,
      ...changedGrants(next, prev)
    });
  },
  create: (ctx, spec) => ctx.owui.post('/api/v1/knowledge/create', spec),
  remove: (ctx, id) => ctx.owui.delete(`${knowledgeBase(id)}/delete`)
};

export const ADAPTERS: Record<Kind, Adapter> = {
  model: modelAdapter,
  prompt: promptAdapter,
  tool: toolAdapter,
  function: functionAdapter,
  skill: skillAdapter,
  knowledge: knowledgeAdapter
};
