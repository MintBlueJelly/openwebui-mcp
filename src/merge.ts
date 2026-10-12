import { createHash } from 'node:crypto';
import { isPlainObject, type JsonObject } from './values.ts';

const HASH_LENGTH = 16;

/**
 * Objects merge key by key; arrays, scalars and null replace. Open WebUI's whole-form POSTs reset
 * any omitted field, so a patch is always merged onto the freshly read form, never sent alone.
 */
export function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch;
  const out: JsonObject = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = key in base ? deepMerge(base[key], value) : value;
  }
  return out;
}

export function canonical(value: unknown): string {
  return (
    JSON.stringify(value, (_key, item: unknown) => {
      if (!isPlainObject(item)) return item;
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map(key => [key, item[key]])
      );
    }) ?? 'null'
  );
}

export function equal(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

export interface Change {
  path: string;
  before: unknown;
  after: unknown;
}

export function diff(before: unknown, after: unknown, path = ''): Change[] {
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap(key => diff(before[key], after[key], path === '' ? key : `${path}.${key}`));
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    return before.flatMap((item, index) => diff(item, after[index], `${path}[${index}]`));
  }
  return equal(before, after) ? [] : [{ path: path === '' ? '(root)' : path, before, after }];
}

/**
 * Hashes the redacted view, so nothing the agent sees is derived from a secret. A secret rotated
 * between preview and apply is harmless: the apply restores secrets from the state it re-reads.
 */
export function stateHash(redactedState: unknown): string {
  return createHash('sha256').update(canonical(redactedState)).digest('hex').slice(0, HASH_LENGTH);
}
