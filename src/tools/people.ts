import * as z from 'zod';
import { encodeSegment } from '../client.ts';
import { ToolError } from '../errors.ts';
import { deepMerge } from '../merge.ts';
import { execute, type Plan, runSteps, type Step } from '../plan.ts';
import { redact } from '../redact.ts';
import { type Context, CREATE, DELETE, defineTool, READ, WRITE } from '../registry.ts';
import { asArray, asRecord, type JsonObject, omit, pick } from '../values.ts';
import { baseHashArg } from './settings.ts';

// The safe projection: never settings (direct-connection keys), oauth, scim or info.
const USER_FIELDS = ['id', 'name', 'email', 'role', 'last_active_at', 'timezone', 'status_message'];

async function userState(ctx: Context, id: string): Promise<JsonObject> {
  return pick(await ctx.owui.get(`/api/v1/users/${encodeSegment(id)}/info`), USER_FIELDS);
}

export async function planUser(ctx: Context, id: string, changes: JsonObject): Promise<Plan> {
  const allowed = ['name', 'email', 'role'];
  const unknown = Object.keys(changes).filter(key => !allowed.includes(key));
  if (unknown.length) {
    throw new ToolError(
      `not editable on a user: ${unknown.join(', ')} (editable: ${allowed.join(', ')})`
    );
  }
  if (changes.role !== undefined && !['admin', 'user', 'pending'].includes(String(changes.role))) {
    throw new ToolError('role must be admin, user or pending');
  }
  const live = await userState(ctx, id);
  const next = { ...live, ...changes };
  return {
    target: `user:${id}`,
    before: live,
    after: next,
    ...(changes.role !== undefined
      ? {
          notes: [
            ...(changes.role === 'admin' && live.role !== 'admin'
              ? [
                  'Promoting to admin gives this account full control of the instance, including the sign-in settings this server refuses to change.'
                ]
              : []),
            "With OAuth role management on, Open WebUI re-derives the role from the identity provider at the user's next sign-in."
          ]
        }
      : {}),
    // The update responds with the full user record (settings, oauth); it is discarded.
    apply: async () => {
      await ctx.owui.post(`/api/v1/users/${encodeSegment(id)}/update`, changes);
      return userState(ctx, id);
    }
  };
}

async function groupState(ctx: Context, id: string): Promise<JsonObject> {
  const group = asRecord(await ctx.owui.get(`/api/v1/groups/id/${encodeSegment(id)}/export`));
  return {
    name: group.name,
    description: group.description,
    parent_group_id: group.parent_group_id ?? null,
    permissions: group.permissions ?? {},
    data: group.data ?? {},
    user_ids: [...asArray(group.user_ids)].sort()
  };
}

export async function planGroup(
  ctx: Context,
  id: string,
  changes: JsonObject,
  addUserIds: string[] = [],
  removeUserIds: string[] = []
): Promise<Plan> {
  const live = await groupState(ctx, id);
  const { user_ids: userIds, ...rest } = changes;
  if (userIds !== undefined) {
    throw new ToolError('change membership with add_user_ids / remove_user_ids, not user_ids');
  }
  const unknown = Object.keys(rest).filter(key => !(key in live));
  if (unknown.length) throw new ToolError(`not editable on a group: ${unknown.join(', ')}`);
  // Open WebUI replaces permissions wholesale; merging here makes a partial patch safe.
  const merged = asRecord(deepMerge(live, rest));
  const members = new Set(asArray(live.user_ids));
  for (const user of addUserIds) members.add(user);
  for (const user of removeUserIds) members.delete(user);
  const next = { ...merged, user_ids: [...members].sort() };
  const base = `/api/v1/groups/id/${encodeSegment(id)}`;
  return {
    target: `group:${id}`,
    before: redact(live),
    after: redact(next),
    apply: async () => {
      const { user_ids: _members, ...form } = next;
      const { user_ids: _old, ...oldForm } = live;
      const steps: Step[] = [];
      if (JSON.stringify(form) !== JSON.stringify(oldForm)) {
        steps.push(['update', () => ctx.owui.post(`${base}/update`, form)]);
      }
      if (addUserIds.length) {
        steps.push([
          'add members',
          () => ctx.owui.post(`${base}/users/add`, { user_ids: addUserIds })
        ]);
      }
      if (removeUserIds.length) {
        steps.push([
          'remove members',
          () => ctx.owui.post(`${base}/users/remove`, { user_ids: removeUserIds })
        ]);
      }
      await runSteps(steps);
      return redact(await groupState(ctx, id));
    }
  };
}

const userIdsArg = z.array(z.string()).optional();

export const peopleTools = [
  defineTool({
    name: 'list_users',
    title: 'List users',
    description:
      'List users (30 per page) with id, name, email, role and last activity. Group membership is in get_user and get_group.',
    input: z.object({
      query: z.string().optional().describe('Match name or email'),
      order_by: z
        .enum(['name', 'email', 'created_at', 'last_active_at', 'updated_at', 'role'])
        .optional(),
      direction: z.enum(['asc', 'desc']).optional(),
      page: z.number().int().min(1).default(1)
    }),
    annotations: READ,
    run: async ({ query, order_by: orderBy, direction, page }, ctx) => {
      const response = asRecord(
        await ctx.owui.get('/api/v1/users/search', { query, order_by: orderBy, direction, page })
      );
      const users = asArray(response.users).map(user => pick(user, USER_FIELDS));
      return { total: response.total, page, users };
    }
  }),
  defineTool({
    name: 'get_user',
    title: 'Get user',
    description:
      'One user: profile basics, role, whether active now, group memberships, and the models, knowledge bases and tools they can access.',
    input: z.object({ id: z.string() }),
    annotations: READ,
    run: async ({ id }, ctx) => {
      const [info, preview] = await Promise.all([
        ctx.owui.get(`/api/v1/users/${encodeSegment(id)}/info`),
        ctx.owui.get(`/api/v1/users/${encodeSegment(id)}/preview`)
      ]);
      return {
        ...pick(info, [...USER_FIELDS, 'is_active', 'groups']),
        access: omit(preview, ['user'])
      };
    }
  }),
  defineTool({
    name: 'update_user',
    title: 'Update user',
    description:
      'Change a user\'s name, email or role (admin, user, pending). Passwords are not set here. Requires preview_change(target "user") first and its base_hash.',
    input: z.object({
      id: z.string(),
      changes: z.object({
        name: z.string().optional(),
        email: z.string().optional(),
        role: z.enum(['admin', 'user', 'pending']).optional()
      }),
      base_hash: baseHashArg
    }),
    annotations: WRITE,
    run: async ({ id, changes, base_hash: baseHash }, ctx) => {
      return execute(await planUser(ctx, id, changes), baseHash);
    }
  }),
  defineTool({
    name: 'delete_user',
    title: 'Delete user',
    description:
      'Permanently delete a user account and its data in Open WebUI. Open WebUI refuses to delete the primary admin or the calling account. With OAuth sign-up enabled, the person gets a fresh account at their next sign-in.',
    input: z.object({ id: z.string() }),
    annotations: DELETE,
    run: async ({ id }, ctx) => {
      const user = await userState(ctx, id);
      await ctx.owui.delete(`/api/v1/users/${encodeSegment(id)}`);
      return { deleted: 'user', ...user };
    }
  }),
  defineTool({
    name: 'list_groups',
    title: 'List groups',
    description: 'All groups with member counts, parent group and the permissions each one grants.',
    input: z.object({}),
    annotations: READ,
    run: async (_args, ctx) => {
      const groups = asArray(await ctx.owui.get('/api/v1/groups/'));
      return groups.map(group =>
        pick(group, [
          'id',
          'name',
          'description',
          'parent_group_id',
          'member_count',
          'permissions',
          'data',
          'updated_at'
        ])
      );
    }
  }),
  defineTool({
    name: 'get_group',
    title: 'Get group',
    description:
      'One group: editable state (name, description, parent, permissions, data, direct member ids), members with names (effective incl. inherited), and its effective permissions and accessible models, knowledge and tools.',
    input: z.object({
      id: z.string(),
      page: z.number().int().min(1).default(1).describe('Members page (30 per page)')
    }),
    annotations: READ,
    run: async ({ id, page }, ctx) => {
      const [state, members, preview] = await Promise.all([
        groupState(ctx, id),
        ctx.owui.get(`/api/v1/groups/id/${encodeSegment(id)}/members`, {
          membership: 'effective',
          page
        }),
        ctx.owui.get(`/api/v1/groups/id/${encodeSegment(id)}/preview`)
      ]);
      const memberList = asRecord(members);
      return {
        id,
        state,
        members: {
          total: memberList.total,
          counts: memberList.counts,
          items: asArray(memberList.items).map(member =>
            pick(member, ['id', 'name', 'email', 'role', 'membership_type', 'via_group_ids'])
          )
        },
        preview: omit(preview, ['user'])
      };
    }
  }),
  defineTool({
    name: 'create_group',
    title: 'Create group',
    description:
      'Create a group. permissions uses the default-permissions tree ({workspace, sharing, chat, features, …}); groups can only grant more than the defaults. data.config: {share: true|false|"members", default_models: [ids]}.',
    input: z.object({
      name: z.string().min(1),
      description: z.string().default(''),
      parent_group_id: z.string().optional(),
      permissions: z.record(z.string(), z.unknown()).optional(),
      data: z.record(z.string(), z.unknown()).optional(),
      user_ids: userIdsArg
    }),
    annotations: CREATE,
    run: async ({ user_ids: userIds, ...form }, ctx) => {
      let group: JsonObject = {};
      const steps: Step[] = [
        [
          'create',
          async () => {
            group = asRecord(await ctx.owui.post('/api/v1/groups/create', form));
          }
        ]
      ];
      if (userIds?.length) {
        steps.push([
          'add members',
          () =>
            ctx.owui.post(`/api/v1/groups/id/${encodeSegment(String(group.id))}/users/add`, {
              user_ids: userIds
            })
        ]);
      }
      await runSteps(steps);
      return {
        created: 'group',
        ...pick(group, ['id', 'name']),
        members_added: userIds?.length ?? 0
      };
    }
  }),
  defineTool({
    name: 'update_group',
    title: 'Update group',
    description:
      'Change a group\'s name, description, parent, permissions or data (deep-merged onto the live group, so a partial permissions patch is safe) and add or remove members. Requires preview_change(target "group") first and its base_hash.',
    input: z.object({
      id: z.string(),
      changes: z.record(z.string(), z.unknown()).default({}),
      add_user_ids: userIdsArg,
      remove_user_ids: userIdsArg,
      base_hash: baseHashArg
    }),
    annotations: WRITE,
    run: async (
      { id, changes, add_user_ids: add, remove_user_ids: remove, base_hash: baseHash },
      ctx
    ) => {
      return execute(await planGroup(ctx, id, changes, add, remove), baseHash);
    }
  }),
  defineTool({
    name: 'delete_group',
    title: 'Delete group',
    description:
      'Delete a group. Its child groups move to its parent, and every access grant naming the group is deleted with it.',
    input: z.object({ id: z.string() }),
    annotations: DELETE,
    run: async ({ id }, ctx) => {
      const state = await groupState(ctx, id);
      await ctx.owui.delete(`/api/v1/groups/id/${encodeSegment(id)}/delete`);
      return {
        deleted: 'group',
        id,
        name: state.name,
        members: asArray(state.user_ids).length
      };
    }
  })
];
