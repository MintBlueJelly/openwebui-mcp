import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWED_ROUTES, PROTECTED_KEYS } from '../src/domains.ts';

function sorted(values: string[]): string[] {
  return [...values].sort();
}

test('allowed routes are sorted by pattern within each method', () => {
  for (const method of ['GET', 'POST', 'DELETE']) {
    const patterns = ALLOWED_ROUTES.filter(([routeMethod]) => routeMethod === method).map(
      ([, pattern]) => pattern.source
    );
    assert.deepEqual(patterns, sorted(patterns), method);
  }
});

test('protected keys are sorted by pattern', () => {
  const patterns = PROTECTED_KEYS.map(pattern => pattern.source);
  assert.deepEqual(patterns, sorted(patterns));
});
