import * as z from 'zod';
import { ToolError } from '../../errors.ts';
import { diff } from '../../merge.ts';
import { execute, summarize } from '../../plan.ts';
import { redact } from '../../redact.ts';
import { CREATE, DELETE, defineTool, READ, WRITE } from '../../registry.ts';
import { asArray, asRecord, type JsonObject, pick } from '../../values.ts';
import { baseHashArg } from '../settings.ts';
import { ADAPTERS, CODE_KINDS, KINDS, kindArg, knowledgeBase } from './adapters.ts';
import { planCode, riskSignals } from './code.ts';
import { items, listItems } from './listing.ts';
import { planWorkspace } from './update.ts';
import { planValves, readValves, valveSchema } from './valves.ts';

export { KINDS, type Kind, kindArg } from './adapters.ts';
export { planCode, riskSignals } from './code.ts';
export { planWorkspace } from './update.ts';
export { planValves } from './valves.ts';

const REINDEX_TIMEOUT_MS = 60 * 60 * 1000;

const idArg = z
  .string()
  .min(1)
  .describe("The item's id (for prompts: the prompt id, not the /command)");

export const workspaceTools = [
  defineTool({
    name: 'list_workspace_items',
    title: 'List workspace items',
    description:
      'List workspace items of one kind with their key properties. "model": custom models / presets (paged); "model_override": admin overrides of provider models; "provider_model": the models the configured connections offer (read-only). Paged kinds (model, prompt, skill, knowledge) return 30 per page.',
    input: z.object({
      kind: z.enum([...KINDS, 'model_override', 'provider_model']),
      query: z
        .string()
        .optional()
        .describe(
          'Text filter: names, plus whatever else Open WebUI matches for the kind (descriptions, owners, base model)'
        ),
      page: z.number().int().min(1).default(1)
    }),
    annotations: READ,
    run: async ({ kind, query, page }, ctx) => listItems(ctx, kind, query, page)
  }),
  defineTool({
    name: 'get_workspace_item',
    title: 'Get workspace item',
    description:
      "Read one workspace item's editable state (the shape update_workspace_item patches) plus context: tool/function valves (secrets redacted) and their schema, a knowledge base's file names. Tool and function source and full skill content only with include_source.",
    input: z.object({
      kind: kindArg,
      id: idArg,
      include_source: z
        .boolean()
        .default(false)
        .describe('Include tool/function Python source and full skill content')
    }),
    annotations: READ,
    run: async ({ kind, id, include_source: includeSource }, ctx) => {
      const adapter = ADAPTERS[kind];
      const raw = await adapter.get(ctx, id);
      const state = redact(adapter.state(raw));
      if (kind === 'skill' && !includeSource && typeof state.content === 'string') {
        state.content = `<${state.content.split('\n').length} lines — pass include_source to read>`;
      }
      const info: JsonObject = {
        kind,
        id,
        state,
        ...pick(raw, ['user_id', 'type', 'version_id', 'created_at', 'updated_at', 'write_access'])
      };
      if (CODE_KINDS.has(kind)) {
        const code = typeof raw.content === 'string' ? raw.content : null;
        info.source =
          code === null
            ? null
            : includeSource
              ? redact({ source: code }).source
              : `<${code.split('\n').length} lines — pass include_source to read>`;
      }
      if (kind === 'tool') {
        info.functions = asArray(raw.specs).map(spec => pick(spec, ['name', 'description']));
      }
      if (kind === 'tool' || kind === 'function') {
        const { valves, spec, isSecret } = await readValves(ctx, kind, id);
        info.valves = redact(valves, isSecret);
        info.valves_schema = valveSchema(spec, isSecret);
      }
      if (kind === 'knowledge') {
        const files = asRecord(await ctx.owui.get(`${knowledgeBase(id)}/files`, { page: 1 }));
        info.files = {
          total: files.total,
          first_page: items(files).map(file =>
            pick(file, ['id', 'filename', 'directory_path', 'updated_at'])
          )
        };
      }
      return info;
    }
  }),
  defineTool({
    name: 'get_workspace_history',
    title: 'Get workspace item history',
    description:
      "Version history of a model, prompt, tool, function or skill. Without version ids: the list of versions (20 per page). With version_id: that version's snapshot. With from_id and to_id: the diff between two versions.",
    input: z.object({
      kind: kindArg,
      id: idArg,
      page: z.number().int().min(1).default(1),
      version_id: z.string().optional(),
      from_id: z.string().optional(),
      to_id: z.string().optional()
    }),
    annotations: READ,
    run: async ({ kind, id, page, version_id: versionId, from_id: fromId, to_id: toId }, ctx) => {
      const history = ADAPTERS[kind].history;
      if (history === undefined) throw new ToolError(`${kind} has no version history`);
      if (fromId !== undefined && toId !== undefined) {
        if (history.diff) return redact(await history.diff(ctx, id, fromId, toId));
        const [from, to] = await Promise.all([
          history.entry(ctx, id, fromId),
          history.entry(ctx, id, toId)
        ]);
        return {
          from_id: fromId,
          to_id: toId,
          changes: summarize(diff(redact(asRecord(from).snapshot), redact(asRecord(to).snapshot)))
        };
      }
      if (versionId !== undefined) return redact(await history.entry(ctx, id, versionId));
      return redact(await history.list(ctx, id, page));
    }
  }),
  defineTool({
    name: 'create_workspace_item',
    title: 'Create workspace item',
    description:
      'Create a model, prompt, skill or knowledge base (tools and functions are code: use set_workspace_code). spec by kind — model: {id, name, base_model_id (provider model it builds on; omit to override the provider model with this id), meta: {description, toolIds, knowledge, capabilities, tags}, params: {system, temperature, …}, access_grants}; prompt: {command, name, content, tags, access_grants}; skill: {id, name, description, content}; knowledge: {name, description}. access_grants: [{principal_type: "user"|"group", principal_id ("*" = everyone), permission: "read"|"write"}].',
    input: z.object({ kind: kindArg, spec: z.record(z.string(), z.unknown()) }),
    annotations: CREATE,
    run: async ({ kind, spec }, ctx) => {
      if (CODE_KINDS.has(kind)) {
        throw new ToolError(`${kind}s are code: create them with set_workspace_code`);
      }
      const created = asRecord(await ADAPTERS[kind].create(ctx, spec));
      return { created: kind, ...pick(created, ['id', 'name', 'command', 'type', 'is_active']) };
    }
  }),
  defineTool({
    name: 'update_workspace_item',
    title: 'Update workspace item',
    description:
      'Change fields of a workspace item (not tool/function source — that is set_workspace_code). `changes` is deep-merged onto the state get_workspace_item returns (objects merge, lists and scalars replace — e.g. access_grants or meta.toolIds are replaced whole). is_active / is_global changes are applied through Open WebUI\'s toggles. Requires preview_change(target "workspace") first and its base_hash.',
    input: z.object({
      kind: kindArg,
      id: idArg,
      changes: z.record(z.string(), z.unknown()),
      base_hash: baseHashArg
    }),
    annotations: WRITE,
    run: async ({ kind, id, changes, base_hash: baseHash }, ctx) =>
      execute(await planWorkspace(ctx, kind, id, changes), baseHash)
  }),
  defineTool({
    name: 'set_workspace_code',
    title: 'Set tool or function code',
    description:
      'Create a workspace tool or function, or replace its Python source. Open WebUI imports and runs this code inside its own process on save and on every use: it can read every stored secret and the database and change any setting, so it is outside every protection this server enforces. Requires preview_change(target "code", kind, id, changes: {content, name, description}) first — the preview flags risky constructs (environment, processes, network, filesystem, Open WebUI internals, package installs) — and its base_hash. New functions start inactive; activate them with update_workspace_item.',
    input: z.object({
      kind: z.enum(['tool', 'function']),
      id: idArg,
      content: z.string().min(1).describe('The complete Python source'),
      name: z.string().optional().describe('Required when creating'),
      description: z.string().optional(),
      base_hash: baseHashArg
    }),
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true
    },
    run: async ({ kind, id, content, name, description, base_hash: baseHash }, ctx) =>
      execute(await planCode(ctx, kind, id, { content, name, description }), baseHash)
  }),
  defineTool({
    name: 'set_workspace_valves',
    title: 'Set tool or function valves',
    description:
      'Change a tool\'s or function\'s admin valves (its settings). Only the named valves change; the rest are kept. Secret valves: "<redacted>" keeps, "" clears; new secret values are refused, and a credential cannot follow its URL valve to a new host. Requires preview_change(target "valves") first and its base_hash.',
    input: z.object({
      kind: z.enum(['tool', 'function']),
      id: idArg,
      changes: z.record(z.string(), z.unknown()),
      base_hash: baseHashArg
    }),
    annotations: WRITE,
    run: async ({ kind, id, changes, base_hash: baseHash }, ctx) =>
      execute(await planValves(ctx, kind, id, changes), baseHash)
  }),
  defineTool({
    name: 'rollback_workspace_item',
    title: 'Roll back workspace item',
    description:
      "Restore a model, prompt, tool, function or skill to an earlier version from get_workspace_history (inspect it there first). For tools and functions this reinstates and runs that version's code; the result shows the code that came back and its risk signals. Access grants are not restored; for prompts the /command is kept too.",
    input: z.object({ kind: kindArg, id: idArg, version_id: z.string() }),
    annotations: WRITE,
    run: async ({ kind, id, version_id: versionId }, ctx) => {
      const adapter = ADAPTERS[kind];
      if (adapter.history === undefined) throw new ToolError(`${kind} has no version history`);
      // Code is not part of the editable state; it is reported here, so the source a rollback
      // reinstates reaches the transcript with its risk signals.
      const view = (item: JsonObject) => ({
        ...redact(adapter.state(item)),
        ...(CODE_KINDS.has(kind) ? { content: item.content ?? null } : {})
      });
      const raw = await adapter.get(ctx, id);
      const before = view(raw);
      await adapter.history.rollback(ctx, id, versionId, raw);
      const stored = await adapter.get(ctx, id);
      const signals =
        CODE_KINDS.has(kind) && typeof stored.content === 'string' && stored.content !== raw.content
          ? riskSignals(stored.content)
          : [];
      return {
        target: `${kind}:${id}`,
        restored: versionId,
        changes: summarize(diff(before, view(stored))),
        ...(signals.length ? { risk_signals: signals } : {})
      };
    }
  }),
  defineTool({
    name: 'delete_workspace_item',
    title: 'Delete workspace item',
    description:
      'Permanently delete a workspace item. Deleting a knowledge base drops its vector collection; deleting a model, tool or function also deletes its version history. There is no undo.',
    input: z.object({ kind: kindArg, id: idArg }),
    annotations: DELETE,
    run: async ({ kind, id }, ctx) => {
      const adapter = ADAPTERS[kind];
      const raw = await adapter.get(ctx, id);
      await adapter.remove(ctx, id);
      return { deleted: kind, id, name: raw.name };
    }
  }),
  defineTool({
    name: 'reindex_knowledge',
    title: 'Reindex knowledge',
    description:
      'Re-embed knowledge. scope "metadata": only knowledge-base names and descriptions (fast). scope "all": every file in every knowledge base — needed after changing the embedding model or chunking; it runs synchronously for up to an hour, so a client timeout does not mean it failed: do not retry, check the files later.',
    input: z.object({ scope: z.enum(['metadata', 'all']) }),
    annotations: { ...WRITE, destructiveHint: false, idempotentHint: false },
    run: async ({ scope }, ctx) => {
      const path =
        scope === 'all' ? '/api/v1/knowledge/reindex' : '/api/v1/knowledge/metadata/reindex';
      return {
        scope,
        result: await ctx.owui.post(path, {}, undefined, { timeoutMs: REINDEX_TIMEOUT_MS })
      };
    }
  })
];
