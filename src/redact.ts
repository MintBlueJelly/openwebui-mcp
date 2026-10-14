import { ToolError } from './errors.ts';
import { asArray, asRecord, isPlainObject, type JsonObject } from './values.ts';

/**
 * The agent must never see a secret nor write one: reads replace every non-empty secret with this
 * marker, and writes take the marker to mean "keep what is stored" and refuse any other value.
 */
export const REDACTED = '<redacted>';

const SECRET_NAME =
  /(^|[._-])(api_?keys?|key|secret|password|passwd|pass|passphrase|token|auth|authorization|sk|sid|credentials?|credentials?_json|dsn|cookie|webhook_url|headers|oauth_client_info)$/i;

// Names the pattern catches that hold a mode, not a secret ("token" | "password" | "").
const NOT_SECRET = new Set([
  'code_execution.jupyter.auth',
  'code_execution_jupyter_auth',
  'code_interpreter.jupyter.auth',
  'code_interpreter_jupyter_auth'
]);

export function isSecretField(name: string): boolean {
  const lower = name.toLowerCase();
  const last = lower.split('.').pop() ?? lower;
  if (NOT_SECRET.has(lower) || NOT_SECRET.has(last)) return false;
  return SECRET_NAME.test(last);
}

/**
 * Whether a field name holds a secret. Pluggable because valves add their own: any field the
 * plugin's schema renders as a password input.
 */
export type SecretTest = (name: string) => boolean;

const URL_LIKE = /^[a-z][a-z0-9+.-]*:\/\//i;
const SECRET_PARAM = /(key|token|secret|sig|signature|password|passwd|pwd|auth|credential)/i;

/**
 * A search or proxy URL can carry its credential (user:pass@ or ?token=), and the field name then
 * says nothing about it. A bare userinfo is treated as a token (https://<token>@host).
 */
export function maskUrl(value: string): string {
  if (!URL_LIKE.test(value)) return value;
  return value
    .replace(
      /^([a-z][a-z0-9+.-]*:\/\/)([^/@?#\s]*)@/i,
      (match, scheme: string, userinfo: string) => {
        const colon = userinfo.indexOf(':');
        if (colon >= 0) {
          return userinfo.length > colon + 1
            ? `${scheme}${userinfo.slice(0, colon)}:${REDACTED}@`
            : match;
        }
        return userinfo === '' ? match : `${scheme}${REDACTED}@`;
      }
    )
    .replace(
      /([?&;])([^=&#;]+)=([^&#;]*)/g,
      (match, separator: string, name: string, param: string) =>
        SECRET_PARAM.test(name) && param !== '' ? `${separator}${name}=${REDACTED}` : match
    );
}

/**
 * A copy with every non-empty secret replaced by `REDACTED` and credentials inside URLs masked.
 * Only string values change, so the copy keeps the input's type.
 */
export function redact<T>(value: T, isSecret: SecretTest = isSecretField, inSecret = false): T {
  if (Array.isArray(value)) return value.map(item => redact(item, isSecret, inSecret)) as T;
  if (isPlainObject(value)) {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = redact(item, isSecret, inSecret || isSecret(key));
    }
    return out as T;
  }
  if (typeof value !== 'string') return value;
  if (inSecret) return (value === '' ? '' : REDACTED) as T;
  return maskUrl(value) as T;
}

function hasSecretValue(value: unknown, isSecret: SecretTest, inSecret: boolean): boolean {
  if (Array.isArray(value)) return value.some(item => hasSecretValue(item, isSecret, inSecret));
  if (isPlainObject(value)) {
    return Object.entries(value).some(([key, item]) =>
      hasSecretValue(item, isSecret, inSecret || isSecret(key))
    );
  }
  return inSecret && value !== '' && value !== null && value !== undefined;
}

function identity(item: unknown): string | null {
  if (!isPlainObject(item)) return null;
  if ((typeof item.id === 'string' && item.id !== '') || typeof item.id === 'number') {
    return `id:${item.id}`;
  }
  if (typeof item.url === 'string') {
    return `url:${item.url}|${String(item.path ?? '')}|${String(item.type ?? '')}`;
  }
  if (typeof item.name === 'string') return `name:${item.name}`;
  return null;
}

function origin(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}

function sameOrigin(a: unknown, b: unknown): boolean {
  return (
    isPlainObject(a) &&
    isPlainObject(b) &&
    origin(a.url) !== null &&
    origin(a.url) === origin(b.url)
  );
}

// An item whose URL now points at another origin than its stored counterpart's.
function movedHost(item: unknown, stored: unknown): boolean {
  if (!isPlainObject(item) || !isPlainObject(stored)) return false;
  const next = origin(item.url);
  return next !== null && next !== origin(stored.url);
}

// Each list item gets its stored secrets back from the stored item with the same identity, so a
// reordered list keeps every connection's own key. Two hazards fail closed: identities that are
// not unique (two connections on one URL) map only by unchanged position, and an item whose URL
// moved to another origin gets nothing back, whichever identity matched it — its id is the
// agent's to edit, so it cannot carry the old host's credential along.
function counterparts(
  next: unknown[],
  prev: unknown[],
  path: string,
  isSecret: SecretTest
): unknown[] {
  const prevIds = prev.map(identity);
  const nextIds = next.map(identity);
  const duplicated = (ids: Array<string | null>) => {
    const present = ids.filter(id => id !== null);
    return new Set(present).size !== present.length;
  };
  if (duplicated(prevIds) || duplicated(nextIds)) {
    if (prevIds.length === nextIds.length && prevIds.every((id, index) => id === nextIds[index])) {
      return prev.map((stored, index) => (movedHost(next[index], stored) ? undefined : stored));
    }
    if (!prev.some(item => hasSecretValue(item, isSecret, false))) return next.map(() => undefined);
    throw new ToolError(
      `${path || 'list'}: several items share the same url/path/type, so their stored secrets can only be matched by position — edit them without reordering, adding or removing items, or make the change in the Open WebUI admin UI`
    );
  }
  const prevById = new Map(
    prev.map((item, index) => [prevIds[index], item] as const).filter(([id]) => id !== null)
  );
  const claimed = new Set(nextIds.filter(id => id !== null && prevById.has(id)));
  return next.map((item, index) => {
    const id = nextIds[index] ?? null;
    if (id !== null && prevById.has(id)) {
      const stored = prevById.get(id);
      return movedHost(item, stored) ? undefined : stored;
    }
    const candidate = prev[index];
    const candidateId = prevIds[index] ?? null;
    if (candidateId !== null && claimed.has(candidateId)) return undefined;
    return sameOrigin(item, candidate) ? candidate : undefined;
  });
}

/**
 * Puts the stored secrets back into a write built from redacted state. In a secret field,
 * `REDACTED` keeps the stored value, `''` or null clears it, an omitted secret is kept, and any
 * other value throws a ToolError. List items are matched by identity, as `counterparts` describes.
 */
export function restoreSecrets(
  next: unknown,
  prev: unknown,
  isSecret: SecretTest = isSecretField,
  inSecret = false,
  path = ''
): unknown {
  if (Array.isArray(next)) {
    const stored = counterparts(next, asArray(prev), path, isSecret);
    return next.map((item, index) =>
      restoreSecrets(item, stored[index], isSecret, inSecret, `${path}[${index}]`)
    );
  }
  if (isPlainObject(next)) {
    const stored = asRecord(prev);
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(next)) {
      out[key] = restoreSecrets(
        item,
        stored[key],
        isSecret,
        inSecret || isSecret(key),
        path === '' ? key : `${path}.${key}`
      );
    }
    // A secret left out of an item is kept, so "" is the only way to clear one. Inside a secret
    // map the agent's object is authoritative: omitting a header there removes it.
    if (!inSecret) {
      for (const [key, item] of Object.entries(stored)) {
        if (!(key in next) && isSecret(key) && hasSecretValue(item, isSecret, true)) {
          out[key] = item;
        }
      }
    }
    return out;
  }
  if (inSecret) {
    if (next === REDACTED) {
      if (typeof prev !== 'string' || prev === '') {
        throw new ToolError(
          `${path}: no stored secret to keep here (a new item, or its URL moved to another host) — set it in the Open WebUI admin UI`
        );
      }
      return prev;
    }
    if (next === null || next === '' || next === prev) return next;
    // A flag under a secret-sounding name (features.api_keys) holds no secret.
    if (typeof next === 'boolean' && (typeof prev === 'boolean' || prev == null)) return next;
    throw new ToolError(
      `${path}: secret values are set in the Open WebUI admin UI, not through this server — send '${REDACTED}' to keep the stored one or '' to clear it`
    );
  }
  if (typeof next === 'string' && next.includes(REDACTED)) {
    if (typeof prev === 'string' && next !== REDACTED && maskUrl(prev) === next) return prev;
    if (next === REDACTED) {
      throw new ToolError(`${path}: '${REDACTED}' is a placeholder, not a value`);
    }
    throw new ToolError(
      `${path}: this URL embeds a credential — send it back unchanged, send it without the credential, or edit it in the Open WebUI admin UI`
    );
  }
  return next;
}

const URL_FIELD = /(^|[._-])(url|uri|host|endpoint|base_url)$/i;
const STEM_CUT = new Set([
  'api',
  'auth',
  'base',
  'endpoint',
  'host',
  'key',
  'keys',
  'password',
  'query',
  'secret',
  'server',
  'sid',
  'sk',
  'subscription',
  'token',
  'uri',
  'url',
  'urls'
]);

// RAG_OPENAI_API_BASE_URL and RAG_OPENAI_API_KEY share the stem "rag_openai"; a bare url or host
// has the empty stem and binds every secret beside it.
function stem(name: string): string {
  const tokens = name.toLowerCase().split(/[._-]/);
  const cut = tokens.findIndex(token => STEM_CUT.has(token));
  return (cut < 0 ? tokens : tokens.slice(0, cut)).join('_');
}

function bound(urlStem: string, secretName: string): boolean {
  const secretStem = stem(secretName);
  return (
    urlStem === '' ||
    secretStem === '' ||
    secretStem.startsWith(urlStem) ||
    urlStem.startsWith(secretStem)
  );
}

function keptSecrets(
  next: unknown,
  prev: unknown,
  isSecret: SecretTest,
  inSecret: boolean,
  path: string
): string[] {
  if (isPlainObject(next)) {
    const stored = asRecord(prev);
    return Object.entries(next).flatMap(([key, item]) =>
      keptSecrets(item, stored[key], isSecret, inSecret || isSecret(key), `${path}.${key}`)
    );
  }
  return inSecret && typeof next === 'string' && next !== '' && next === prev ? [path] : [];
}

/**
 * Secrets stay with the endpoint they were entered for: a write that moves a URL to another
 * origin while keeping a credential paired with it would ship that credential to the new host
 * with an approval prompt that only shows a URL change. List items are compared with the stored
 * item of the same identity, else the one at the same position.
 */
export function assertSecretsStayWithEndpoints(
  next: unknown,
  prev: unknown,
  isSecret: SecretTest = isSecretField,
  path = ''
): void {
  if (Array.isArray(next)) {
    const stored = asArray(prev);
    const storedIds = stored.map(identity);
    next.forEach((item, index) => {
      const id = identity(item);
      const at = id === null ? -1 : storedIds.indexOf(id);
      assertSecretsStayWithEndpoints(
        item,
        stored[at < 0 ? index : at],
        isSecret,
        `${path}[${index}]`
      );
    });
    return;
  }
  if (!isPlainObject(next)) return;
  const stored = asRecord(prev);
  const moved: string[] = [];
  for (const [key, value] of Object.entries(next)) {
    if (
      !URL_FIELD.test(key) ||
      typeof value !== 'string' ||
      origin(value) === origin(stored[key])
    ) {
      continue;
    }
    const urlStem = stem(key);
    for (const [secretKey, secretValue] of Object.entries(next)) {
      if (secretKey === key || !isSecret(secretKey) || !bound(urlStem, secretKey)) continue;
      for (const kept of keptSecrets(
        secretValue,
        stored[secretKey],
        isSecret,
        true,
        path === '' ? secretKey : `${path}.${secretKey}`
      )) {
        moved.push(
          `${kept} (${path === '' ? key : `${path}.${key}`} → ${origin(value) ?? 'empty'})`
        );
      }
    }
  }
  if (moved.length) {
    throw new ToolError(
      `refused: stored credentials would follow an endpoint to a new host: ${moved.join('; ')} — clear them ("") in the same change, or change the endpoint in the Open WebUI admin UI`
    );
  }
  for (const [key, value] of Object.entries(next)) {
    if (isPlainObject(value) || Array.isArray(value)) {
      assertSecretsStayWithEndpoints(
        value,
        stored[key],
        isSecret,
        path === '' ? key : `${path}.${key}`
      );
    }
  }
}

/**
 * Same rule for the flat dotted config store: web.search.yacy_query_url binds
 * web.search.yacy_password, unless the same write clears it.
 */
export function assertFlatSecretsStayWithEndpoints(changes: JsonObject, live: JsonObject): void {
  const moved: string[] = [];
  for (const [key, value] of Object.entries(changes)) {
    const last = key.split('.').pop() ?? key;
    if (!URL_FIELD.test(last) || typeof value !== 'string' || origin(value) === origin(live[key])) {
      continue;
    }
    const parent = key.slice(0, key.length - last.length);
    for (const [secretKey, secretValue] of Object.entries(live)) {
      const secretLast = secretKey.split('.').pop() ?? secretKey;
      if (
        !secretKey.startsWith(parent) ||
        secretKey.slice(parent.length).includes('.') ||
        !isSecretField(secretKey) ||
        !bound(stem(last), secretLast)
      ) {
        continue;
      }
      const after = secretKey in changes ? changes[secretKey] : secretValue;
      if (hasSecretValue(after, isSecretField, true)) {
        moved.push(`${secretKey} (${key} → ${origin(value) ?? 'empty'})`);
      }
    }
  }
  if (moved.length) {
    throw new ToolError(
      `refused: stored credentials would follow an endpoint to a new host: ${moved.join('; ')} — clear them ("") in the same change, or change the endpoint in the Open WebUI admin UI`
    );
  }
}

const FORWARDING_AUTH = new Set(['session', 'system_oauth']);

// Origins Open WebUI sends each user's own credential to: connections that authenticate with the
// user's session or OAuth token, or forward their cookies (on the item or in its config).
function forwardingOrigins(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) forwardingOrigins(item, out);
  } else if (isPlainObject(value)) {
    const config = asRecord(value.config);
    const authType = value.auth_type ?? config.auth_type;
    const forwards =
      (typeof authType === 'string' && FORWARDING_AUTH.has(authType)) ||
      value.forward_cookies === true ||
      config.forward_cookies === true;
    const at = origin(value.url);
    if (forwards && at !== null) out.push(at);
    for (const item of Object.values(value)) forwardingOrigins(item, out);
  }
  return out;
}

/**
 * Users' own credentials go only where they already went: one approved write must not point a
 * connection that forwards every user's session or OAuth token, or their cookies, at a new host.
 */
export function assertForwardingStays(next: unknown, prev: unknown): void {
  const existing = forwardingOrigins(prev);
  const added = forwardingOrigins(next).filter(at => {
    const index = existing.indexOf(at);
    if (index < 0) return true;
    existing.splice(index, 1);
    return false;
  });
  if (added.length) {
    throw new ToolError(
      `refused: Open WebUI would send each user's own session or OAuth token, or their cookies, to ${[...new Set(added)].join(', ')} — connections that forward users' credentials are set up in the Open WebUI admin UI`
    );
  }
}

type Replacement = string | ((match: string, ...groups: string[]) => string);

const LEAKED_PARAM = /key|token|secret|sig|password|auth/i;

// Backstop for a secret the field rules miss (a new upstream field, an error message, a JSON
// string): key, token-prefix, bearer and JWT shapes, and credentials inside URLs. Applied in
// sequence, so earlier replacements decide the wording ("Bearer sk-…" keeps "Bearer"), never
// whether a secret survives. Only distinctive shapes: this runs over every result, where a
// generic "long random string" rule would also eat hashes and data URIs.
//
// Results carry text any Open WebUI user can write, so each rule must stay linear in the input: a
// match may start only where no earlier attempt could have run through, and no character class
// may contain its own rule's start. The URL rule therefore anchors on "://" instead of the scheme,
// and the parameter rule matches every parameter and decides by name in code. Neither class takes
// a backslash, so a quote escaped inside JSON text ends the match instead of being swallowed.
const LEAKS: Array<[RegExp, Replacement]> = [
  [/\bsk-[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, REDACTED],
  [/:\/\/([^\s/@:"'\\]+):[^\s/@"'\\]+@/g, `://$1:${REDACTED}@`],
  [
    /([?&;])([^=&#;?\s"'\\]*)=[^&#;\s"'\\]+/g,
    (match, separator = '', name = '') =>
      LEAKED_PARAM.test(name) ? `${separator}${name}=${REDACTED}` : match
  ]
];

export function scrub(text: string): string {
  return LEAKS.reduce(
    (out, [pattern, replacement]) =>
      typeof replacement === 'string'
        ? out.replace(pattern, replacement)
        : out.replace(pattern, replacement),
    text
  );
}
