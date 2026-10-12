import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execute, preview } from '../src/plan.ts';
import { invoke } from '../src/registry.ts';
import { TOOLS } from '../src/tools/index.ts';
import { planGroup, planUser } from '../src/tools/people.ts';
import { fakeOwui, reply } from './fake.ts';

function tool(name: string) {
  const found = TOOLS.find(item => item.name === name);
  assert.ok(found, name);
  return found;
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  return first?.type === 'text' ? (first.text ?? '') : '';
}

// What Open WebUI returns for a full user record: settings and OAuth data the projection drops.
const FULL_USER = {
  id: 'u1',
  name: 'Ada',
  email: 'ada@example.test',
  role: 'user',
  settings: { directConnections: { key: 'sk-canaryusersetting1' } },
  oauth: { sub: 'canary-oauth-sub' }
};

test('user listings and updates never carry settings or OAuth data', async () => {
  const { ctx, requests } = fakeOwui({
    'GET /api/v1/users/search': { users: [FULL_USER], total: 1 },
    'GET /api/v1/users/u1/info': FULL_USER,
    'POST /api/v1/users/u1/update': FULL_USER
  });
  const listed = text(await invoke(tool('list_users'), { page: 1 }, ctx));
  assert.equal(/canary/.test(listed), false, listed);

  const plan = await planUser(ctx, 'u1', { name: 'Ada L.' });
  const result = await execute(plan, preview(plan).base_hash);
  assert.equal(/canary/.test(JSON.stringify(result)), false);
  assert.deepEqual(requests.find(request => request.method === 'POST')?.body, { name: 'Ada L.' });
});

test('user updates refuse unknown fields and roles, and note that sign-in re-derives roles', async () => {
  const { ctx } = fakeOwui({ 'GET /api/v1/users/u1/info': FULL_USER });
  await assert.rejects(planUser(ctx, 'u1', { password: 'x' }), /not editable on a user: password/);
  await assert.rejects(
    planUser(ctx, 'u1', { role: 'owner' }),
    /role must be admin, user or pending/
  );
  const plan = await planUser(ctx, 'u1', { role: 'pending' });
  assert.match(String(preview(plan).notes), /next sign-in/);
  const promote = await planUser(ctx, 'u1', { role: 'admin' });
  assert.match(String(preview(promote).notes), /full control of the instance/);
});

test("delete_user relays Open WebUI's refusal and reports only the projected user", async () => {
  const refused = fakeOwui({
    'GET /api/v1/users/u1/info': FULL_USER,
    'DELETE /api/v1/users/u1': () => reply(403, { detail: 'Cannot delete the primary admin' })
  });
  const error = await invoke(tool('delete_user'), { id: 'u1' }, refused.ctx);
  assert.equal(error.isError, true);
  assert.match(text(error), /403: Cannot delete the primary admin/);

  const allowed = fakeOwui({
    'GET /api/v1/users/u1/info': FULL_USER,
    'DELETE /api/v1/users/u1': true
  });
  const done = text(await invoke(tool('delete_user'), { id: 'u1' }, allowed.ctx));
  assert.match(done, /"deleted": "user"/);
  assert.equal(/canary/.test(done), false);
});

const GROUP = {
  name: 'Family',
  description: '',
  parent_group_id: null,
  permissions: { features: { api_keys: false, web_search: true }, chat: { delete: true } },
  data: {},
  user_ids: ['u1']
};

test('a partial permissions patch is merged and sent whole, since Open WebUI replaces it', async () => {
  const { ctx, requests } = fakeOwui({
    'GET /api/v1/groups/id/g1/export': GROUP,
    'POST /api/v1/groups/id/g1/update': true
  });
  const plan = await planGroup(ctx, 'g1', { permissions: { features: { api_keys: true } } });
  await execute(plan, preview(plan).base_hash);
  const sent = requests.find(request => request.path.endsWith('/update'))?.body as {
    permissions: unknown;
  };
  assert.deepEqual(sent.permissions, {
    features: { api_keys: true, web_search: true },
    chat: { delete: true }
  });
});

test('group membership changes are their own steps, and a failure after the first is reported', async () => {
  const { ctx } = fakeOwui({
    'GET /api/v1/groups/id/g1/export': GROUP,
    'POST /api/v1/groups/id/g1/update': true,
    'POST /api/v1/groups/id/g1/users/add': () => reply(500, { detail: 'boom' })
  });
  await assert.rejects(planGroup(ctx, 'g1', { user_ids: ['u2'] }), /add_user_ids/);
  const plan = await planGroup(ctx, 'g1', { description: 'staff' }, ['u2']);
  await assert.rejects(
    execute(plan, preview(plan).base_hash),
    /partially applied — done: update; failed: add members/
  );
});
