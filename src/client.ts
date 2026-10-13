import { ALLOWED_ROUTES, FORBIDDEN_QUERY, SUPPORTED_VERSIONS } from './domains.ts';
import { errorMessage, OwuiHttpError, OwuiUnreachableError, ToolError } from './errors.ts';
import { redact, scrub } from './redact.ts';
import { asRecord } from './values.ts';

type Method = 'GET' | 'POST' | 'DELETE';
type Query = Record<string, string | number | boolean | undefined>;

export function encodeSegment(id: string): string {
  return encodeURIComponent(id);
}

/** For ids that may contain '/', in routes declared with a path converter (model ids). */
export function encodePath(id: string): string {
  return id.split('/').map(encodeURIComponent).join('/');
}

export interface ClientOptions {
  baseUrl: string;
  apiKey: string;
  allowUnsupportedVersion?: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

const VERSION_TTL_MS = 5 * 60 * 1000;
const DETAIL_LIMIT = 300;
const DETAIL_ITEMS = 10;

/**
 * The key is an Open WebUI admin's, so the server itself is the only thing standing between the
 * agent and every chat on the instance. Every request must match ALLOWED_ROUTES, and nothing that
 * returns message content is on it.
 */
export function isAllowed(method: Method, path: string): boolean {
  return ALLOWED_ROUTES.some(
    ([allowedMethod, pattern]) => allowedMethod === method && pattern.test(path)
  );
}

export class OwuiClient {
  readonly #baseUrl: string;
  readonly #apiKey: string;
  readonly #allowUnsupported: boolean;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  #version: { value: string; at: number } | undefined;

  constructor(options: ClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.#apiKey = options.apiKey;
    this.#allowUnsupported = options.allowUnsupportedVersion ?? false;
    this.#fetch = options.fetch ?? fetch;
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  get<T = unknown>(path: string, query?: Query): Promise<T> {
    return this.#request<T>('GET', path, query);
  }

  post<T = unknown>(
    path: string,
    body: unknown = {},
    query?: Query,
    options: RequestOptions = {}
  ): Promise<T> {
    return this.#request<T>('POST', path, query, body, options);
  }

  delete<T = unknown>(path: string, query?: Query): Promise<T> {
    return this.#request<T>('DELETE', path, query);
  }

  /**
   * Cached for `VERSION_TTL_MS`. Never called on initialize or tools/list: gateways health-check
   * every backend every few seconds, and those probes must not reach Open WebUI.
   */
  async version(): Promise<string> {
    if (this.#version !== undefined && this.#now() - this.#version.at < VERSION_TTL_MS) {
      return this.#version.value;
    }
    const { version } = await this.get<{ version: string }>('/api/version');
    this.#version = { value: version, at: this.#now() };
    return version;
  }

  /** Whether the operator lifted the version refusal (OPENWEBUI_ALLOW_UNSUPPORTED_VERSION). */
  get allowsUnsupportedVersion(): boolean {
    return this.#allowUnsupported;
  }

  async versionSupported(): Promise<boolean> {
    return SUPPORTED_VERSIONS.includes(await this.version());
  }

  /**
   * On a release this server was not checked against, a whole-form POST may reset a field it does
   * not know, and a new secret field may not match the redaction rules — so both reads and writes
   * are refused, unless the operator opts in.
   */
  async assertSupported(): Promise<void> {
    if (this.#allowUnsupported || (await this.versionSupported())) return;
    throw new ToolError(
      `Open WebUI ${await this.version()} is not a supported version (${SUPPORTED_VERSIONS.join(', ')}); this server refuses to work with it until it is updated (or the operator sets OPENWEBUI_ALLOW_UNSUPPORTED_VERSION=true)`
    );
  }

  async #request<T>(
    method: Method,
    path: string,
    query?: Query,
    body?: unknown,
    options: RequestOptions = {}
  ): Promise<T> {
    const url = new URL(this.#baseUrl + path);
    const basePath = new URL(this.#baseUrl).pathname.replace(/\/+$/, '');
    // Checked on the URL as it will be sent: a '..' segment or an encoded separator in an id
    // must not walk the request onto a route the allowlist does not name.
    const sent = url.pathname.slice(basePath.length);
    if (sent !== path || /%2f|%5c/i.test(path) || !isAllowed(method, sent)) {
      throw new ToolError(`refused: ${method} ${path} is not on this server's route allowlist`);
    }
    for (const [key, value] of Object.entries(query ?? {})) {
      if (FORBIDDEN_QUERY.has(key.toLowerCase())) {
        throw new ToolError(`refused: query parameter ${key}`);
      }
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const timeoutMs = options.timeoutMs ?? this.#timeoutMs;
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${this.#apiKey}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // A redirect could land on a route the allowlist does not name.
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      // fetch reports every network failure as "fetch failed"; the cause code is what helps.
      throw new OwuiUnreachableError(
        `${method} ${path}: Open WebUI at ${url.origin} is unreachable (${networkCause(error, timeoutMs)})`
      );
    }
    if (response.status >= 300 && response.status < 400) {
      throw new OwuiHttpError(
        response.status,
        `${method} ${path} was redirected (${response.status}); not followed`
      );
    }
    const text = await response.text();
    if (!response.ok) {
      const detail = options.opaqueErrors ? '' : describeError(text);
      throw new OwuiHttpError(
        response.status,
        `${method} ${path} failed with ${response.status}${detail}`
      );
    }
    if (text === '') return null as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new OwuiHttpError(
        response.status,
        `${method} ${path} returned a body that is not JSON`
      );
    }
  }
}

function networkCause(error: unknown, timeoutMs: number): string {
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return `no response within ${timeoutMs} ms`;
  }
  const cause = error instanceof Error ? asRecord(error.cause) : {};
  if (typeof cause.code === 'string') return cause.code;
  if (typeof cause.message === 'string') return cause.message;
  return errorMessage(error);
}

export interface RequestOptions {
  timeoutMs?: number;
  /** For routes that relay a remote service's own error text (connection checks): status only. */
  opaqueErrors?: boolean;
}

/**
 * Open WebUI's 422 bodies carry each failing field's `input` — for a whole-form write that is the
 * sent object with its secrets restored. Only the location and message of each error survive.
 */
export function describeError(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return '';
  }
  const record = asRecord(parsed);
  const detail = record.detail ?? record.message ?? record.error;
  let summary: string;
  if (Array.isArray(detail)) {
    summary = detail
      .slice(0, DETAIL_ITEMS)
      .map(item => {
        const error = asRecord(item);
        const location = Array.isArray(error.loc) ? error.loc.join('.') : '';
        return `${location}: ${String(error.msg ?? error.type ?? 'invalid')}`;
      })
      .join('; ');
  } else if (typeof detail === 'string') {
    summary = detail;
  } else if (detail !== undefined) {
    summary = JSON.stringify(redact(detail));
  } else {
    return '';
  }
  const capped = summary.length > DETAIL_LIMIT ? `${summary.slice(0, DETAIL_LIMIT)}…` : summary;
  return `: ${scrub(capped)}`;
}
