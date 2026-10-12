import { ToolError } from '../../errors.ts';
import type { Plan } from '../../plan.ts';
import {
  assertSecretsStayWithEndpoints,
  isSecretField,
  maskUrl,
  REDACTED,
  redact,
  restoreSecrets,
  type SecretTest
} from '../../redact.ts';
import type { Context } from '../../registry.ts';
import { asRecord, type JsonObject, pick } from '../../values.ts';
import { functionBase, type Kind, toolBase } from './adapters.ts';

function valvesBase(kind: Kind, id: string): string {
  if (kind === 'tool') return toolBase(id);
  if (kind === 'function') return functionBase(id);
  throw new ToolError(`only tools and functions have valves, not ${kind}`);
}

function valveSecrets(spec: unknown): SecretTest {
  const properties = asRecord(asRecord(spec).properties);
  const passwords = new Set(
    Object.entries(properties)
      .filter(([, property]) => asRecord(asRecord(property).input).type === 'password')
      .map(([name]) => name)
  );
  return name => passwords.has(name) || isSecretField(name);
}

export async function readValves(ctx: Context, kind: Kind, id: string) {
  const base = valvesBase(kind, id);
  const [valves, spec] = await Promise.all([
    ctx.owui.get(`${base}/valves`),
    ctx.owui.get(`${base}/valves/spec`)
  ]);
  return { valves: asRecord(valves), spec, isSecret: valveSecrets(spec) };
}

// Defaults are evaluated when Open WebUI loads the plugin, and community plugins commonly default a
// key from the environment (Field(default=os.environ.get(...))), so a secret valve's default is a
// secret too.
export function valveSchema(spec: unknown, isSecret: SecretTest): JsonObject {
  const properties = asRecord(asRecord(spec).properties);
  return Object.fromEntries(
    Object.entries(properties).map(([name, property]) => {
      const summary = pick(property, ['type', 'default', 'description', 'enum']);
      if (typeof summary.default === 'string') {
        summary.default =
          isSecret(name) && summary.default !== '' ? REDACTED : maskUrl(summary.default);
      }
      return [name, summary];
    })
  );
}

export async function planValves(
  ctx: Context,
  kind: Kind,
  id: string,
  changes: JsonObject
): Promise<Plan> {
  const { valves, spec, isSecret } = await readValves(ctx, kind, id);
  const known = Object.keys(asRecord(asRecord(spec).properties));
  const unknown = Object.keys(changes).filter(key => known.length > 0 && !known.includes(key));
  if (unknown.length) {
    throw new ToolError(
      `unknown valves for ${kind} ${id}: ${unknown.join(', ')} (known: ${known.join(', ')})`
    );
  }
  // The update replaces the whole stored object, so the merged full set is always sent.
  const next = asRecord(restoreSecrets({ ...valves, ...changes }, valves, isSecret));
  assertSecretsStayWithEndpoints(next, valves, isSecret);
  return {
    target: `valves:${kind}:${id}`,
    before: redact(valves, isSecret),
    after: redact(next, isSecret),
    notes: ["A valve set to null reverts to the plugin's default."],
    apply: async () => {
      await ctx.owui.post(`${valvesBase(kind, id)}/valves/update`, next);
      return redact((await readValves(ctx, kind, id)).valves, isSecret);
    }
  };
}
