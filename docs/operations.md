# Operations

Task recipes for the [operator](tools.md#glossary). Variables, ports and log formats are in the
[configuration reference](configuration.md); a first deployment is walked through in the
[quick start](quickstart.md).

## Restrict access to `/mcp`

`/mcp` has no authentication. Whoever reaches it can call every tool, code writes included. Pick
at least one of these:

- **Bind to loopback** when the client runs on the same host:
  `docker run -p 127.0.0.1:8000:8000 …`.
- **Keep it on a private network**: a container network or Kubernetes namespace that only the
  client or gateway can reach. In Kubernetes, add a `NetworkPolicy` that admits only the gateway's
  pods.
- **Put an authenticating gateway or reverse proxy in front**, and make the server reachable only
  from it.

Web pages are kept out on their own: a request whose `Origin` is not localhost or listed in
`ALLOWED_ORIGINS` gets `403` ([Endpoints](configuration.md#endpoints)).

`/health` reveals nothing beyond liveness, and may stay reachable for probes.

## Connect a client

Any MCP client that speaks streamable HTTP can connect to `http://<host>:<port>/mcp`. The README
has the set-up for [common clients](../README.md#connect-your-client), Open WebUI itself included.

The server is stateless and needs no session affinity, so it can run with several replicas behind a
load balancer.

## Connect a gateway

An aggregating MCP gateway can list this server as an HTTP backend at `/mcp`.

- Health checks are cheap: `initialize`, `tools/list` and `/health` never contact Open WebUI.
- `resources/list`, `resources/templates/list` and `prompts/list` answer empty lists, so the backend
  is not marked degraded.
- Gateways that prefix tool names leave room: every tool name is at most 25 characters.

## Require approval for writes

The server forces a preview before updates. Whether a person approves each write is up to the
client.

- **By name:** allow the read-only tools and leave every other tool on "ask". The
  [tools table](tools.md#tools) lists which tools write.
- **By annotation:** treat `readOnlyHint: false` as "ask". Every write tool carries it.
- **For the approver:** read the preview shown before each write. The `base_hash` ensures the
  write repeats the previewed change on an unchanged state; it cannot ensure the preview was read.

In Claude Code, MCP tools prompt unless allowed, so list only the read-only tools under
`permissions.allow`:

```json
{
  "permissions": {
    "allow": [
      "mcp__openwebui__get_overview",
      "mcp__openwebui__get_settings",
      "mcp__openwebui__preview_change"
    ]
  }
}
```

Extend the list with the other read-only tools from the table.

## Use search mode

`TOOL_MODE=search` lists only two tools: `search_tools`, which finds tools by keyword and returns
their schemas, and `call_tool`, which runs one. It suits clients that load every tool schema into
the model's context up front, such as some local-model setups.

- **Do not use it behind approval rules keyed on tool names.** Every read and write becomes the same
  `call_tool`.
- **`call_tool` is annotated destructive**, so clients that gate on annotations ask for every call,
  reads included.
- **The real annotations are in `search_tools` output**, for clients that can use them.

## Restrict the key to the server's endpoints

Open WebUI can limit which paths API keys may call. This narrows what a leaked key can reach, but
it applies to **every** API key on the instance.

1. In Open WebUI, open Admin Panel › Settings › General and turn on **API Key Endpoint
   Restrictions**.
2. Set **Allowed Endpoints** to the paths this server calls:

   ```text
   /api/models/base,/api/usage,/api/v1/analytics,/api/v1/audio,/api/v1/auths/admin/config,/api/v1/chats/config,/api/v1/configs,/api/v1/evaluations,/api/v1/functions,/api/v1/groups,/api/v1/images,/api/v1/knowledge,/api/v1/models,/api/v1/prompts,/api/v1/retrieval,/api/v1/skills,/api/v1/tasks,/api/v1/tools,/api/v1/users,/ollama,/openai
   ```

   Open WebUI matches each entry as an exact path or a prefix followed by `/`. The list keeps chats,
   files, memories, notes, channels and folders out of a leaked key's reach. Some prefixes, such as
   `/api/v1/users` and `/api/v1/analytics`, also cover routes the server never calls.
3. Call `get_overview` and `get_usage_report` once to confirm nothing answers 403.

The list follows the server's route allowlist. Check it again after upgrading this server.

## Upgrade Open WebUI

1. Check [Compatibility](configuration.md#compatibility) for the target version. If it is not
   listed, upgrade this server first to a release that supports it. Until then, every tool except
   `get_overview` refuses to run.
2. Upgrade Open WebUI.
3. Call `get_overview`: `open_webui.version` shows the new version, and `open_webui.support` shows
   `supported`.

The server re-checks the version at most five minutes after Open WebUI changes; restart it to check
at once.

## Upgrade this server

1. Read the release notes between your tag and the target. A major version marks a breaking change:
   a tool removed or renamed, an input schema changed incompatibly, an environment variable renamed
   or removed, an Open WebUI version dropped, or a stricter default.
2. Change the pinned image tag and restart.
3. If clients gate approval by tool name, compare the [tools table](tools.md#tools) with your rules.
4. If you use endpoint restrictions, compare the list above with your **Allowed Endpoints**.

## Rotate the key

An Open WebUI account has one API key, and creating a new one replaces it at once. The server fails
with 401 from that moment until it restarts with the new key.

1. In Open WebUI, sign in as the service account and regenerate its API key (Settings › Account).
2. Set `OPENWEBUI_API_KEY` to the new key and restart the server.

To revoke access, delete the key in the same place, or set the service account's role to `pending`.
Every tool then fails with 401 or 403.

## Read the audit log

Each call of a write tool prints one JSON line on stdout. The [Logs](configuration.md#logs)
reference lists the fields. To keep only audit lines:

```sh
docker logs <container> 2>/dev/null | grep '"audit":'
```

The server keeps no log of its own. Collect stdout with your platform's log pipeline.

## Troubleshoot

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Open WebUI at <origin> is unreachable (<cause>)` | `OPENWEBUI_URL` does not reach Open WebUI from inside the container: `ENOTFOUND` is a name the container cannot resolve (a different network, or a host name that only works outside), `ECONNREFUSED` a wrong port (use Open WebUI's container port, `8080`) | Put both containers on one network and use Open WebUI's service or container name ([quick start](quickstart.md#2-start-the-server)) |
| `get_overview` shows `access: the API key cannot read the configuration` | The key is wrong, or its account is not an admin | Check the key and the account's role |
| `… failed with 401` | The key is invalid, or its account is not an admin | Check the key and the account's role |
| `… failed with 403` | API keys are off, endpoint restrictions block the path, or a non-admin account lacks the API-keys permission | See [`OPENWEBUI_API_KEY`](configuration.md#openwebui_api_key) |
| `Open WebUI <version> is not a supported version` | Open WebUI runs a release this server does not support | See [Upgrade Open WebUI](#upgrade-open-webui) |
| Out-of-memory restarts | The container limit is below the heap cap | See [Image](configuration.md#image) |
| `refused: … is not on this server's route allowlist` | A tool tried a route outside the allowlist; a bug | Report it as an issue |
| `403` with `Invalid Origin: <host>` | A browser-based client calls `/mcp` from a page that is not on localhost | Add the page's host name to `ALLOWED_ORIGINS` |
| Startup exits with `<NAME> is required` or `TOOL_MODE must be …` | A required variable is missing, or `TOOL_MODE` is invalid | See [Environment](configuration.md#environment) |
| `… was redirected (3xx); not followed` | `OPENWEBUI_URL` points at a proxy that redirects, often `http` → `https` or a missing path prefix | Use the final URL |
