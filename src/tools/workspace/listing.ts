import type { Context } from '../../registry.ts';
import { asArray, asRecord, type JsonObject, pick } from '../../values.ts';
import type { Kind } from './adapters.ts';

function matches(query: string | undefined, ...fields: unknown[]): boolean {
  if (query === undefined || query === '') return true;
  const needle = query.toLowerCase();
  return fields.some(field => typeof field === 'string' && field.toLowerCase().includes(needle));
}

export function items(response: unknown): unknown[] {
  if (Array.isArray(response)) return response;
  const record = asRecord(response);
  return Array.isArray(record.items) ? record.items : Array.isArray(record.data) ? record.data : [];
}

function modelSummary(model: JsonObject): JsonObject {
  const meta = asRecord(model.meta);
  const params = asRecord(model.params);
  return {
    ...pick(model, ['id', 'name', 'base_model_id', 'is_active', 'updated_at']),
    description: meta.description,
    system_prompt_set: typeof params.system === 'string' && params.system !== '',
    tool_ids: meta.toolIds,
    knowledge: asArray(meta.knowledge).length,
    hidden: meta.hidden
  };
}

export async function listItems(
  ctx: Context,
  kind: Kind | 'model_override' | 'provider_model',
  query: string | undefined,
  page: number
) {
  switch (kind) {
    // The paged list leaves out avatars, which are data URIs and can make /models/all tens of MB.
    case 'model': {
      const response = asRecord(await ctx.owui.get('/api/v1/models/list', { query, page }));
      return {
        total: response.total,
        page,
        items: items(response).map(asRecord).map(modelSummary)
      };
    }
    case 'model_override': {
      const all = items(await ctx.owui.get('/api/v1/models/base')).map(asRecord);
      return all.filter(model => matches(query, model.id, model.name)).map(modelSummary);
    }
    case 'provider_model': {
      const all = items(await ctx.owui.get('/api/models/base')).map(asRecord);
      return all
        .filter(model => matches(query, model.id, model.name))
        .map(model => pick(model, ['id', 'name', 'owned_by', 'connection_type', 'urlIdx']));
    }
    case 'prompt': {
      const response = asRecord(await ctx.owui.get('/api/v1/prompts/list', { query, page }));
      return {
        total: response.total,
        page,
        items: items(response).map(item =>
          pick(item, ['id', 'command', 'name', 'tags', 'is_active', 'updated_at'])
        )
      };
    }
    case 'tool': {
      const all = items(await ctx.owui.get('/api/v1/tools/list')).map(asRecord);
      return all
        .filter(tool => matches(query, tool.id, tool.name))
        .map(tool => ({
          ...pick(tool, ['id', 'name', 'updated_at']),
          description: asRecord(tool.meta).description,
          functions: asArray(tool.specs).map(spec => asRecord(spec).name)
        }));
    }
    case 'function': {
      const all = items(await ctx.owui.get('/api/v1/functions/list')).map(asRecord);
      return all
        .filter(fn => matches(query, fn.id, fn.name))
        .map(fn => ({
          ...pick(fn, ['id', 'name', 'type', 'is_active', 'is_global', 'updated_at']),
          description: asRecord(fn.meta).description
        }));
    }
    case 'skill': {
      const response = asRecord(await ctx.owui.get('/api/v1/skills/list', { query, page }));
      return {
        total: response.total,
        page,
        items: items(response).map(item =>
          pick(item, ['id', 'name', 'description', 'is_active', 'updated_at'])
        )
      };
    }
    case 'knowledge': {
      const response = asRecord(await ctx.owui.get('/api/v1/knowledge/search', { query, page }));
      return {
        total: response.total,
        page,
        items: items(response).map(item => ({
          ...pick(item, ['id', 'name', 'description', 'file_count', 'updated_at']),
          source: asRecord(asRecord(item).meta).source ?? 'local'
        }))
      };
    }
  }
}
