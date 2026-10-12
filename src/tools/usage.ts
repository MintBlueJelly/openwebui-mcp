import * as z from 'zod';
import { encodePath } from '../client.ts';
import { ToolError } from '../errors.ts';
import { defineTool, READ } from '../registry.ts';
import { asArray, asRecord, type JsonObject } from '../values.ts';

const dateArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();

// Open WebUI filters on message timestamps in epoch seconds; dates are taken as UTC days. Date.parse
// rolls an impossible day over (2026-02-31 becomes March 3), so the parsed day must read back equal.
function epoch(date: string | undefined, endOfDay = false): number | undefined {
  if (date === undefined) return undefined;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date) {
    throw new ToolError(`invalid date ${date}`);
  }
  return Math.floor(ms / 1000) + (endOfDay ? 86_399 : 0);
}

export const usageTools = [
  defineTool({
    name: 'get_usage_report',
    title: 'Get usage report',
    description:
      'Aggregate usage from Open WebUI\'s admin analytics — counts and token totals only, never message content. by: "summary" (totals plus who is active right now), "model" (messages, users, chats and tokens per model), "user" (messages and tokens per user), "day" (messages per model per day or hour). Counts are assistant messages.',
    input: z.object({
      by: z.enum(['summary', 'model', 'user', 'day']),
      start: dateArg.describe('YYYY-MM-DD (UTC), inclusive'),
      end: dateArg.describe('YYYY-MM-DD (UTC), inclusive'),
      group_id: z.string().optional().describe('Only members of this group (including subgroups)'),
      granularity: z.enum(['daily', 'hourly']).default('daily').describe('For by="day"'),
      limit: z.number().int().min(1).max(500).default(50).describe('For by="user"')
    }),
    annotations: READ,
    run: async ({ by, start, end, group_id: groupId, granularity, limit }, ctx) => {
      const range = { start_date: epoch(start), end_date: epoch(end, true), group_id: groupId };
      const period = { start: start ?? 'beginning', end: end ?? 'now' };
      switch (by) {
        case 'summary': {
          const [summary, live] = await Promise.all([
            ctx.owui.get('/api/v1/analytics/summary', range),
            ctx.owui.get('/api/usage')
          ]);
          return { period, ...asRecord(summary), right_now: live };
        }
        case 'model': {
          const [models, tokens] = await Promise.all([
            ctx.owui.get('/api/v1/analytics/models', range),
            ctx.owui.get('/api/v1/analytics/tokens', range)
          ]);
          const byModel = new Map<string, JsonObject>();
          for (const row of asArray(asRecord(models).models)) {
            byModel.set(String(asRecord(row).model_id), { ...asRecord(row) });
          }
          for (const row of asArray(asRecord(tokens).models)) {
            const id = String(asRecord(row).model_id);
            byModel.set(id, { ...byModel.get(id), ...asRecord(row) });
          }
          const { models: _rows, ...totals } = asRecord(tokens);
          return { period, totals, models: [...byModel.values()] };
        }
        case 'user':
          return {
            period,
            ...asRecord(await ctx.owui.get('/api/v1/analytics/users', { ...range, limit }))
          };
        case 'day':
          return {
            period,
            granularity,
            ...asRecord(await ctx.owui.get('/api/v1/analytics/daily', { ...range, granularity }))
          };
      }
    }
  }),
  defineTool({
    name: 'get_feedback_report',
    title: 'Get feedback report',
    description:
      "Model feedback: without model_id, the Elo leaderboard of all rated models; with model_id, that model's win/loss history, top chat tags and its individual ratings. Ratings carry the score and tags; the raters' free-text reasons and comments only with include_comments. Never includes the rated chats.",
    input: z.object({
      model_id: z.string().optional(),
      days: z.number().int().min(0).default(30).describe('History window; 0 = all time'),
      include_comments: z.boolean().default(false),
      page: z.number().int().min(1).default(1).describe('Ratings page (30 per page)')
    }),
    annotations: READ,
    run: async ({ model_id: modelId, days, include_comments: includeComments, page }, ctx) => {
      if (modelId === undefined) return await ctx.owui.get('/api/v1/evaluations/leaderboard');
      const model = encodePath(modelId);
      const [history, overview, feedbacks] = await Promise.all([
        ctx.owui.get(`/api/v1/evaluations/leaderboard/${model}/history`, { days }),
        ctx.owui.get(`/api/v1/analytics/models/${model}/overview`, { days }),
        ctx.owui.get('/api/v1/evaluations/feedbacks/list', { model_id: modelId, page })
      ]);
      const list = asRecord(feedbacks);
      const ratings = asArray(list.items).map(raw => {
        const item = asRecord(raw);
        const data = asRecord(item.data);
        const meta = asRecord(item.meta);
        return {
          rating: data.rating,
          sibling_model_ids: data.sibling_model_ids,
          tags: meta.tags ?? data.tags,
          arena: meta.arena,
          by: asRecord(item.user).name,
          at: item.created_at,
          ...(includeComments ? { reason: data.reason, comment: data.comment } : {})
        };
      });
      return {
        model_id: modelId,
        history: asRecord(history).history,
        chat_tags: asRecord(overview).tags,
        ratings: { total: list.total, page, items: ratings }
      };
    }
  })
];
