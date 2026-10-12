import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createIndex, tokenize } from '../src/search.ts';

test('tokenize lowercases, splits and strips plural s', () => {
  assert.deepEqual(tokenize('update_settings RAG chunk-sizes'), [
    'update',
    'setting',
    'rag',
    'chunk',
    'size'
  ]);
});

test('search ranks a name match above a description mention', () => {
  const search = createIndex([
    { name: 'delete_group', title: 'Delete group', text: 'Remove a group' },
    {
      name: 'update_group',
      title: 'Update group',
      text: 'Change a group; to delete one use delete_group'
    },
    {
      name: 'get_settings',
      title: 'Get settings',
      text: 'Read a settings domain such as retrieval'
    }
  ]);
  assert.equal(search('delete group', 3)[0]?.name, 'delete_group');
  assert.deepEqual(
    search('retrieval settings', 1).map(hit => hit.name),
    ['get_settings']
  );
  assert.deepEqual(search('nothing matches', 3), []);
});
