import * as z from 'zod';
import { DOMAIN_NAMES, DOMAINS, isProtectedKey, sideEffectDomain } from '../domains.ts';
import { ToolError } from '../errors.ts';
import { deepMerge, diff } from '../merge.ts';
import { execute, type Plan } from '../plan.ts';
import {
  assertFlatSecretsStayWithEndpoints,
  assertForwardingStays,
  assertSecretsStayWithEndpoints,
  isSecretField,
  redact,
  restoreSecrets
} from '../redact.ts';
import { type Context, defineTool, READ, WRITE } from '../registry.ts';
import { asRecord, type JsonObject } from '../values.ts';

export const domainArg = z
  .enum(DOMAIN_NAMES)
  .describe(`Settings domain: ${DOMAIN_NAMES.join(', ')}`);
export const baseHashArg = z
  .string()
  .min(1)
  .describe(
    'base_hash from preview_change with the same arguments (required); the write is refused if the state changed since or the arguments differ'
  );

export async function readDomain(ctx: Context, name: string): Promise<JsonObject> {
  const domain = DOMAINS[name];
  if (domain === undefined) throw new ToolError(`unknown settings domain '${name}'`);
  const responses = await Promise.all(domain.read.map(request => ctx.owui.get(request.path)));
  return domain.toState === undefined ? asRecord(responses[0]) : domain.toState(responses);
}

export async function planSettings(ctx: Context, name: string, changes: JsonObject): Promise<Plan> {
  const domain = DOMAINS[name];
  if (domain === undefined) throw new ToolError(`unknown settings domain '${name}'`);
  if (domain.write === undefined) {
    throw new ToolError(`settings domain '${name}' is read-only here: ${domain.description}`);
  }
  const write = domain.write;

  const live = await readDomain(ctx, name);
  const next = asRecord(restoreSecrets(deepMerge(live, changes), live));
  assertSecretsStayWithEndpoints(next, live);
  assertForwardingStays(next, live);
  const touched = diff(live, next).map(change => change.path.split(/[.[]/)[0] ?? '');
  const blocked = touched.filter(field => domain.protectedFields?.includes(field));
  if (blocked.length) {
    throw new ToolError(
      `refused: ${[...new Set(blocked)].join(', ')} control sign-in and API-key access and stay with the operator (Open WebUI admin UI)`
    );
  }

  return {
    target: `settings:${name}`,
    before: redact(live),
    after: redact(next),
    ...(domain.notes ? { notes: domain.notes } : {}),
    apply: async () => {
      for (const request of write(next, live)) await ctx.owui.post(request.path, request.body);
      return redact(await readDomain(ctx, name));
    }
  };
}

async function exportConfig(ctx: Context): Promise<JsonObject> {
  return await ctx.owui.get<JsonObject>('/api/v1/configs/export');
}

export async function planConfig(ctx: Context, changes: JsonObject): Promise<Plan> {
  const keys = Object.keys(changes);
  if (keys.length === 0) throw new ToolError('no keys to set');
  const protectedKeys = keys.filter(isProtectedKey);
  if (protectedKeys.length) {
    throw new ToolError(
      `refused: ${protectedKeys.join(', ')} control sign-in and API-key access and stay with the operator`
    );
  }
  const routed = keys
    .map(key => [key, sideEffectDomain(key)] as const)
    .filter(([, domain]) => domain !== undefined);
  if (routed.length) {
    throw new ToolError(
      `refused: ${routed.map(([key, domain]) => `${key} → update_settings(domain="${domain}")`).join('; ')} — a raw config write skips the reload Open WebUI performs for these`
    );
  }

  const live = await exportConfig(ctx);
  // Open WebUI seeds every key it knows at startup, so a key the store lacks is a typo or a
  // legacy alias row (OPENAI_API_CONFIGS.0.…) that the next restart would fold away.
  const unknown = keys.filter(key => !(key in live));
  if (unknown.length) {
    throw new ToolError(
      `unknown config keys: ${unknown.join(', ')} — use the exact dotted keys get_config returns`
    );
  }
  const before: JsonObject = {};
  const next: JsonObject = {};
  for (const key of keys) {
    before[key] = live[key];
    next[key] = restoreSecrets(changes[key], live[key], isSecretField, isSecretField(key), key);
  }
  assertFlatSecretsStayWithEndpoints(next, live);
  assertForwardingStays(next, before);
  return {
    target: 'config',
    before: redact(before),
    after: redact(next),
    notes: ["Each key's whole value is replaced (no deep merge inside a dict-valued key)."],
    apply: async () => {
      await ctx.owui.post('/api/v1/configs/import', { config: next });
      const stored = await exportConfig(ctx);
      return redact(Object.fromEntries(keys.map(key => [key, stored[key]])));
    }
  };
}

export const settingsTools = [
  defineTool({
    name: 'get_config',
    title: 'Get config keys',
    description:
      'Read Open WebUI\'s stored configuration as flat dotted keys (e.g. rag.top_k, web.search.engine, ui.default_models). This is the database\'s source of truth; deployment environment variables only seed missing keys on first start. Secrets read as "<redacted>" (set) or "" (unset). Prefer get_settings for a domain\'s grouped, documented view; use this for keys no domain covers or to search across everything.',
    input: z.object({
      prefix: z
        .string()
        .optional()
        .describe('Only keys under this namespace, e.g. "rag", "web.search", "ui"'),
      keys: z.array(z.string()).optional().describe('Only these exact keys')
    }),
    annotations: READ,
    run: async ({ prefix, keys }, ctx) => {
      const all = await exportConfig(ctx);
      const wanted = Object.keys(all)
        .sort()
        .filter(
          key =>
            (prefix === undefined || key === prefix || key.startsWith(`${prefix}.`)) &&
            (keys === undefined || keys.includes(key))
        );
      const out = redact(Object.fromEntries(wanted.map(key => [key, all[key]])));
      const missing = (keys ?? []).filter(key => !(key in all));
      return missing.length ? { config: out, not_stored: missing } : out;
    }
  }),
  defineTool({
    name: 'get_settings',
    title: 'Get settings domain',
    description:
      'Read one admin settings domain as Open WebUI\'s admin endpoints present it (UPPER_SNAKE fields), with notes on how writes to it behave. Secrets read as "<redacted>" (set) or "" (unset). get_overview lists every domain with what it covers; use get_config for keys no domain exposes.',
    input: z.object({ domain: domainArg }),
    annotations: READ,
    run: async ({ domain }, ctx) => {
      const notes = DOMAINS[domain]?.notes;
      return {
        domain,
        settings: redact(await readDomain(ctx, domain)),
        ...(notes ? { notes } : {})
      };
    }
  }),
  defineTool({
    name: 'update_settings',
    title: 'Update settings domain',
    description:
      'Change fields of one settings domain. `changes` is deep-merged onto the live settings (objects merge, lists and scalars replace), and the complete result is written — Open WebUI resets omitted fields, so never send a domain\'s full state by hand. Secrets: "<redacted>" keeps the stored value, "" clears it; new secret values are refused (the operator sets them in the Open WebUI admin UI). Sign-in fields are refused, and a credential cannot follow its URL to a new host. Requires preview_change(target "settings") first and its base_hash. Returns the applied changes and anything Open WebUI stored differently.',
    input: z.object({
      domain: domainArg,
      changes: z
        .record(z.string(), z.unknown())
        .describe(
          'Partial settings object, e.g. {"TOP_K": 8, "web": {"WEB_SEARCH_RESULT_COUNT": 5}}'
        ),
      base_hash: baseHashArg
    }),
    annotations: WRITE,
    run: async ({ domain, changes, base_hash: baseHash }, ctx) => {
      return execute(await planSettings(ctx, domain, changes), baseHash);
    }
  }),
  defineTool({
    name: 'set_config',
    title: 'Set config keys',
    description:
      'Write dotted config keys directly (Open WebUI\'s config import), for keys no settings domain exposes. Each key\'s whole value is replaced. Only keys Open WebUI already stores. Refused: sign-in keys, and keys whose dedicated endpoint performs a reload (connections, tool servers, embedding, reranking, image model, speech engine) — those name the update_settings domain to use. Requires preview_change(target "config") first and its base_hash.',
    input: z.object({
      changes: z.record(z.string(), z.unknown()).describe('{"dotted.key": value, …}'),
      base_hash: baseHashArg
    }),
    annotations: WRITE,
    run: async ({ changes, base_hash: baseHash }, ctx) => {
      return execute(await planConfig(ctx, changes), baseHash);
    }
  })
];
