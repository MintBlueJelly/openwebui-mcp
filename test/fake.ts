import { OwuiClient } from '../src/client.ts';

export interface Recorded {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

type Route = (body: unknown, query: Record<string, string>) => unknown;

export function reply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

// A scripted Open WebUI: routes keyed "METHOD /path", every request recorded.
export function fakeOwui(
  routes: Record<string, Route | unknown>,
  options: { version?: string } = {}
) {
  const requests: Recorded[] = [];
  const table: Record<string, Route | unknown> = {
    'GET /api/version': { version: options.version ?? '0.12.0' },
    ...routes
  };
  const fetchImpl = async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const query = Object.fromEntries(url.searchParams);
    requests.push({ method, path: url.pathname, query, body });
    const route = table[`${method} ${url.pathname}`];
    if (route === undefined) {
      return new Response(JSON.stringify({ detail: 'not found' }), { status: 404 });
    }
    const result = typeof route === 'function' ? (route as Route)(body, query) : route;
    if (result instanceof Response) return result;
    return new Response(JSON.stringify(result ?? true), { status: 200 });
  };
  const client = new OwuiClient({
    baseUrl: 'http://owui.test:8080',
    apiKey: 'sk-testkey000000000',
    fetch: fetchImpl as typeof fetch
  });
  const audits: string[] = [];
  return {
    audits,
    client,
    ctx: { audit: (line: string) => audits.push(line), owui: client },
    requests
  };
}
