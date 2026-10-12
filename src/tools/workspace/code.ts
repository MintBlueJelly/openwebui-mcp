import { ToolError } from '../../errors.ts';
import type { Plan } from '../../plan.ts';
import type { Context } from '../../registry.ts';
import { asRecord, type JsonObject, omit } from '../../values.ts';
import { ADAPTERS, functionBase, type Kind, source, toolBase } from './adapters.ts';
import { items } from './listing.ts';

const RISK_LINES_SHOWN = 12;

// Not a sandbox and not a verdict: a reading aid for the approver, pointing at the lines that
// reach beyond the plugin's own logic.
const RISK_SIGNALS: Array<[string, RegExp]> = [
  ['installs packages (frontmatter requirements)', /^\s*requirements\s*:/],
  ['reads environment variables', /os\.environ|getenv\s*\(/],
  ['runs processes or shell commands', /\bsubprocess\b|os\.system|os\.popen|os\.exec|\bpty\b/],
  ['executes dynamic code', /\beval\s*\(|\bexec\s*\(|__import__|\bimportlib\b|\bcompile\s*\(/],
  [
    'makes network requests',
    /\brequests\b|\bhttpx\b|\baiohttp\b|\burllib\b|\bsocket\b|http\.client|\bwebsockets?\b/
  ],
  [
    'touches the filesystem',
    /\bopen\s*\(|\bpathlib\b|\bshutil\b|os\.(remove|unlink|makedirs|rename|chmod)/
  ],
  ['imports Open WebUI internals (database, config, users)', /\bopen_webui\b/],
  ['uses a database driver', /\bsqlite3\b|\bsqlalchemy\b|\bpsycopg/],
  ['deserializes data', /\bpickle\b|\bmarshal\b|\bdill\b/]
];

export function riskSignals(content: string): string[] {
  const lines = content.split('\n');
  return RISK_SIGNALS.flatMap(([signal, pattern]) => {
    const hits = lines.flatMap((line, index) => (pattern.test(line) ? [index + 1] : []));
    return hits.length
      ? [
          `${signal} — line${hits.length > 1 ? 's' : ''} ${hits.slice(0, RISK_LINES_SHOWN).join(', ')}${hits.length > RISK_LINES_SHOWN ? ', …' : ''}`
        ]
      : [];
  });
}

async function exists(ctx: Context, kind: 'tool' | 'function', id: string): Promise<boolean> {
  const all = items(
    await ctx.owui.get(kind === 'tool' ? '/api/v1/tools/list' : '/api/v1/functions/list')
  );
  return all.some(item => asRecord(item).id === id);
}

export async function planCode(
  ctx: Context,
  kind: Kind,
  id: string,
  changes: JsonObject
): Promise<Plan> {
  if (kind !== 'tool' && kind !== 'function') {
    throw new ToolError(`only tools and functions have code, not ${kind}`);
  }
  const { content, name, description } = changes;
  if (typeof content !== 'string' || content.trim() === '') {
    throw new ToolError('content (the Python source) is required');
  }
  const signals = riskSignals(content);
  const notes = signals.length
    ? [
        `Risk signals in the new source: ${signals.join('; ')}.`,
        'This is a pattern scan, not a review: code it does not flag runs with full access too.'
      ]
    : [
        'No risk signals matched — this is a pattern scan, not a review; the code still runs with full access.'
      ];
  const base = kind === 'tool' ? toolBase(id) : functionBase(id);

  if (!(await exists(ctx, kind, id))) {
    if (typeof name !== 'string' || name === '') {
      throw new ToolError(`no ${kind} ${id} exists; creating one needs name`);
    }
    const meta = typeof description === 'string' ? { description } : {};
    return {
      target: `code:${kind}:${id}`,
      before: null,
      after: { name, description: description ?? null, content },
      notes: [
        ...notes,
        ...(kind === 'function'
          ? ['New functions start inactive; activate with update_workspace_item.']
          : [])
      ],
      apply: async () => {
        await ctx.owui.post(kind === 'tool' ? '/api/v1/tools/create' : '/api/v1/functions/create', {
          id,
          name,
          content,
          meta
        });
        const raw = await ADAPTERS[kind].get(ctx, id);
        return {
          name: raw.name,
          description: asRecord(raw.meta).description ?? null,
          content: raw.content ?? null
        };
      }
    };
  }

  const raw = await ADAPTERS[kind].get(ctx, id);
  const meta = omit(raw.meta, ['manifest', 'has_user_valves', 'toggle']);
  if (typeof description === 'string') meta.description = description;
  const nextName = typeof name === 'string' && name !== '' ? name : raw.name;
  return {
    target: `code:${kind}:${id}`,
    before: {
      name: raw.name,
      description: asRecord(raw.meta).description ?? null,
      content: source(kind, id, raw)
    },
    after: { name: nextName, description: meta.description ?? null, content },
    notes,
    apply: async () => {
      await ctx.owui.post(`${base}/update`, { id, name: nextName, content, meta });
      const stored = await ADAPTERS[kind].get(ctx, id);
      return {
        name: stored.name,
        description: asRecord(stored.meta).description ?? null,
        content: stored.content ?? null
      };
    }
  };
}
