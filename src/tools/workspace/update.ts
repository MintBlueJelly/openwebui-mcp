import { ToolError } from '../../errors.ts';
import { deepMerge } from '../../merge.ts';
import type { Plan } from '../../plan.ts';
import { redact, restoreSecrets } from '../../redact.ts';
import type { Context } from '../../registry.ts';
import { asRecord, type JsonObject } from '../../values.ts';
import { ADAPTERS, CODE_KINDS, type Kind } from './adapters.ts';

export async function planWorkspace(
  ctx: Context,
  kind: Kind,
  id: string,
  changes: JsonObject
): Promise<Plan> {
  if (CODE_KINDS.has(kind) && 'content' in changes) {
    throw new ToolError(`${kind} source is changed with set_workspace_code, not here`);
  }
  const adapter = ADAPTERS[kind];
  const raw = await adapter.get(ctx, id);
  // Open WebUI blanks a model's params for an account without write access to it (admins have it
  // unless ENABLE_ADMIN_WORKSPACE_CONTENT_ACCESS is off), and the update writes params whole.
  if (kind === 'model' && raw.write_access === false) {
    throw new ToolError(
      `refused: Open WebUI hides model ${id}'s params from this account (no write access), so an update would erase them — grant the account access to the model, or change it in the Open WebUI admin UI`
    );
  }
  const live = adapter.state(raw);
  const unknown = Object.keys(changes).filter(key => !(key in live));
  if (unknown.length) {
    throw new ToolError(
      `not editable on a ${kind}: ${unknown.join(', ')} (editable: ${Object.keys(live).join(', ')})`
    );
  }
  const next = asRecord(restoreSecrets(deepMerge(live, changes), live));
  return {
    target: `${kind}:${id}`,
    before: redact(live),
    after: redact(next),
    ...(kind === 'model'
      ? { notes: ['meta and params are written whole from the merged result.'] }
      : {}),
    apply: async () => {
      await adapter.update(ctx, id, next, live, raw);
      return redact(adapter.state(await adapter.get(ctx, id)));
    }
  };
}
