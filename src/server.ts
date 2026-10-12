import type { IncomingMessage, ServerResponse } from 'node:http';
import { originValidation } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { type Context, invoke, READ, type Tool } from './registry.ts';
import { createIndex } from './search.ts';

export type ToolMode = 'full' | 'search';

type Listener = (req: IncomingMessage, res: ServerResponse) => unknown;

/**
 * The HTTP front. /health never touches Open WebUI: liveness probes and gateway health checks must
 * not load it. /mcp sits behind an Origin check against DNS rebinding, where a web page resolves
 * its own name to 127.0.0.1: browsers send Origin on every POST and other clients send none, so a
 * present Origin must be localhost or listed. Host is not checked, since gateways and sidecars dial
 * this server by any service name.
 */
export function httpListener(mcp: Listener, extraOrigins: string[] = []): Listener {
  const validOrigin = originValidation(['localhost', '127.0.0.1', '[::1]', ...extraOrigins]);
  return (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/health') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    } else if (path === '/mcp') {
      if (validOrigin(req, res)) void mcp(req, res);
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    }
  };
}

export function serverFactory(
  tools: Tool[],
  ctx: Context,
  mode: ToolMode,
  version: string
): () => McpServer {
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  const search = createIndex(
    tools.map(tool => ({
      name: tool.name,
      title: tool.title,
      text: `${tool.description} ${JSON.stringify(z.toJSONSchema(tool.input))}`
    }))
  );

  return () => {
    const server = new McpServer({ name: 'openwebui-mcp', version });

    if (mode === 'full') {
      for (const tool of tools) {
        server.registerTool(
          tool.name,
          {
            title: tool.title,
            description: tool.description,
            inputSchema: tool.input,
            annotations: tool.annotations
          },
          args => invoke(tool, args, ctx)
        );
      }
    } else {
      server.registerTool(
        'search_tools',
        {
          title: 'Search tools',
          description:
            "Find the Open WebUI admin tools relevant to a task. Returns each match's name, description, input JSON schema and annotations; run one with call_tool. An empty query lists every tool.",
          inputSchema: z.object({
            query: z
              .string()
              .describe('Keywords describing the task, e.g. "rag chunk size" or "delete group"'),
            limit: z.number().int().min(1).max(50).default(5)
          }),
          annotations: READ
        },
        async ({ query, limit }) => {
          const names =
            query.trim() === ''
              ? tools.map(tool => tool.name)
              : search(query, limit).map(hit => hit.name);
          const matches = names
            .map(name => byName.get(name))
            .filter(tool => tool !== undefined)
            .map(tool => ({
              name: tool.name,
              title: tool.title,
              description: tool.description,
              inputSchema: z.toJSONSchema(tool.input),
              annotations: tool.annotations
            }));
          return { content: [{ type: 'text', text: JSON.stringify(matches, null, 2) }] };
        }
      );

      // Annotated as the most dangerous tool it can reach; the matched tool's own annotations are
      // in search_tools' output for clients that gate on them.
      server.registerTool(
        'call_tool',
        {
          title: 'Call tool',
          description:
            "Run a tool found with search_tools. Arguments are validated against that tool's input schema.",
          inputSchema: z.object({
            name: z.string().describe('Exact tool name from search_tools'),
            arguments: z.record(z.string(), z.unknown()).default({})
          }),
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false
          }
        },
        async ({ name, arguments: args }) => {
          const tool = byName.get(name);
          if (tool === undefined) {
            return {
              isError: true,
              content: [
                { type: 'text', text: `unknown tool '${name}' — use search_tools to find one` }
              ]
            };
          }
          const parsed = tool.input.safeParse(args);
          if (!parsed.success) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `invalid arguments for ${name}: ${z.prettifyError(parsed.error)}`
                }
              ]
            };
          }
          return invoke(tool, parsed.data, ctx);
        }
      );
    }

    // Neither resources nor prompts are offered, but some aggregating gateways probe every surface
    // and mark a backend that answers -32601 as degraded, so both answer empty lists. The tool
    // list is fixed for the process lifetime, so no list_changed notifications are sent.
    server.server.registerCapabilities({
      tools: { listChanged: false },
      resources: {},
      prompts: {}
    });
    server.server.setRequestHandler('resources/list', async () => ({ resources: [] }));
    server.server.setRequestHandler('resources/templates/list', async () => ({
      resourceTemplates: []
    }));
    server.server.setRequestHandler('prompts/list', async () => ({ prompts: [] }));

    return server;
  };
}
