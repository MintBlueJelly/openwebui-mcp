import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonical, deepMerge, diff, stateHash } from '../src/merge.ts';

test('deepMerge merges objects and replaces arrays, scalars and null', () => {
  const base = { a: { b: 1, c: [1, 2] }, d: 'x', e: { f: 1 } };
  assert.deepEqual(deepMerge(base, { a: { c: [3] }, e: null, g: true }), {
    a: { b: 1, c: [3] },
    d: 'x',
    e: null,
    g: true
  });
  assert.deepEqual(base, { a: { b: 1, c: [1, 2] }, d: 'x', e: { f: 1 } }, 'base is not mutated');
});

test('diff reports leaf paths, descending into equal-length arrays', () => {
  assert.deepEqual(diff({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 3] }, d: true }), [
    { path: 'b.c[1]', before: 2, after: 3 },
    { path: 'd', before: undefined, after: true }
  ]);
  assert.deepEqual(diff({ l: [1] }, { l: [1, 2] }), [{ path: 'l', before: [1], after: [1, 2] }]);
  assert.deepEqual(diff({ a: { x: 1, y: 2 } }, { a: { y: 2, x: 1 } }), []);
});

test('canonical and stateHash ignore key order', () => {
  assert.equal(canonical({ b: 1, a: { d: 1, c: 2 } }), '{"a":{"c":2,"d":1},"b":1}');
  assert.equal(stateHash({ a: 1, b: 2 }), stateHash({ b: 2, a: 1 }));
  assert.notEqual(stateHash({ a: 1 }), stateHash({ a: 2 }));
});
