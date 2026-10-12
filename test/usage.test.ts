import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoke } from '../src/registry.ts';
import { TOOLS } from '../src/tools/index.ts';
import { fakeOwui } from './fake.ts';

const report = TOOLS.find(tool => tool.name === 'get_usage_report');

test('usage dates are UTC days, and an impossible day is refused instead of rolled over', async () => {
  assert.ok(report);
  const { ctx, requests } = fakeOwui({ 'GET /api/v1/analytics/users': { users: [] } });
  const rolled = await invoke(report, { by: 'user', start: '2026-02-31', limit: 50 }, ctx);
  assert.equal(rolled.isError, true);
  const valid = await invoke(
    report,
    { by: 'user', start: '2026-02-28', end: '2026-02-28', limit: 50 },
    ctx
  );
  assert.equal(valid.isError, undefined);
  const sent = requests.find(request => request.path === '/api/v1/analytics/users');
  assert.deepEqual(sent?.query, {
    start_date: String(Date.UTC(2026, 1, 28) / 1000),
    end_date: String(Date.UTC(2026, 1, 28) / 1000 + 86_399),
    limit: '50'
  });
});
