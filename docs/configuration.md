# Configuration reference

Everything an [operator](tools.md#glossary) sets or relies on when running the server: environment
variables, the API key, HTTP endpoints, Open WebUI compatibility, the container image and the logs.
For a guided first run, see the [quick start](quickstart.md); for tasks, see
[operations](operations.md).

## Environment

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `OPENWEBUI_API_KEY` | Yes | — | API key of an Open WebUI admin account; see [`OPENWEBUI_API_KEY`](#openwebui_api_key) |
| `OPENWEBUI_URL` | Yes | — | Base URL of Open WebUI as the server reaches it, e.g. `http://open-webui:8080`. Trailing slashes are ignored; a path prefix is kept (`https://example.test/owui`) |
| `ALLOWED_ORIGINS` | No | unset | Comma-separated host names whose web pages may call `/mcp`, besides `localhost`, `127.0.0.1` and `[::1]`; see [Endpoints](#endpoints) |
| `OPENWEBUI_ALLOW_UNSUPPORTED_VERSION` | No | unset | Exactly `true` lets every tool run against an Open WebUI version this server does not support; see [Compatibility](#compatibility) |
| `PORT` | No | `8000` | Port the HTTP server listens on |
| `TOOL_MODE` | No | `full` | `full` lists every tool; `search` lists only `search_tools` and `call_tool` (see [Use search mode](operations.md#use-search-mode)). Any other value stops the server at startup |

A missing or empty required variable stops the server at startup with `<NAME> is required`.

## `OPENWEBUI_API_KEY`

An API key (`sk-…`) of an Open WebUI account with the **admin** role.

- **Use a dedicated service account, not the primary admin.** Open WebUI refuses to change or
  delete its primary admin (the first account) on another admin's behalf, so the agent then cannot
  touch it.
- **API keys must be enabled.** Open WebUI accepts keys only while **API Keys** is on (Admin Panel ›
  Settings › General, `ENABLE_API_KEYS`); otherwise it answers 403 to every call.
- **Endpoint restrictions apply to this key too.** If **API Key Endpoint Restrictions** is on, its
  **Allowed Endpoints** must cover every path the server calls; see
  [Restrict the key](operations.md#restrict-the-key-to-the-servers-endpoints).
- **The server does not check the role.** With a non-admin key it still starts and `get_overview`
  answers, but Open WebUI rejects every admin-only read and write with 401. The list tools for
  prompts, tools, skills, knowledge, groups and users then return only what that account can see,
  without saying so. A non-admin key also needs the `features.api_keys` permission, or Open WebUI
  answers 403 to every call.
- **Everything is recorded as the key's account.** It owns the items the agent creates and appears
  as the author in version history. Each request refreshes its last-active time, so for a few
  minutes after each call it counts as an active user, including in `get_usage_report`.

What the key lets the server reach, and what the server refuses, is explained in
[Security model](security.md#the-admin-key).

## Endpoints

| Path | Behaviour |
| --- | --- |
| `/health` | `200 ok` (`text/plain`). Never contacts Open WebUI, so it is safe for liveness probes and gateway health checks |
| `/mcp` | MCP over streamable HTTP, stateless (no session id). **No authentication**: whoever reaches it can call every tool |
| anything else | `404 not found` |

- The server listens on every interface of its host or container, without TLS. Restrict who can
  reach it; see [Restrict access to `/mcp`](operations.md#restrict-access-to-mcp).
- A request with an `Origin` header is refused with `403` unless the origin's host name is
  `localhost`, `127.0.0.1`, `[::1]` or listed in `ALLOWED_ORIGINS`. Browsers send `Origin` on every
  `POST`; MCP clients and gateways send none and pass. This stops a web page from reaching a
  loopback `/mcp` through DNS rebinding. `Host` is not checked.
- `initialize` and `tools/list` never contact Open WebUI. The first tool call checks Open WebUI's
  version; the result is cached for five minutes.
- `resources/list`, `resources/templates/list` and `prompts/list` answer empty lists.
- Requests to Open WebUI time out after 30 seconds; `reindex_knowledge` with `scope: "all"` waits up
  to an hour. Redirects from Open WebUI are not followed.

## Compatibility

| Open WebUI | Status |
| --- | --- |
| 0.12.0 | Supported |

The list mirrors `SUPPORTED_VERSIONS` in `src/domains.ts`. Each new Open WebUI release is tested
automatically when it appears, and added after its changes have been reviewed
([how](../CONTRIBUTING.md#support-a-new-open-webui-release)).

On any other version, every tool except `get_overview` refuses to run, reads included: a write
could reset a field this server does not know, and a new secret field might not be recognised as
one. `get_overview` reports the version and says it is unsupported.

`OPENWEBUI_ALLOW_UNSUPPORTED_VERSION=true` lifts the refusal. Use it only to evaluate a new Open
WebUI release on a throwaway instance; on a real one it risks exactly the resets and leaks the
refusal prevents.

## Image

| Property | Value |
| --- | --- |
| Base | `node:24-slim`, pinned by digest; Node runs the TypeScript sources directly |
| Memory | V8 heap capped at 320 MiB (`NODE_OPTIONS=--max-old-space-size=320`). Set the container limit to about 1.5 times that, e.g. 512 MiB: every request builds its own MCP server, so memory swings with load |
| Name | `ghcr.io/mintbluejelly/openwebui-mcp` |
| Platforms | `linux/amd64`, `linux/arm64` |
| Port | `8000` (`PORT` is preset) |
| Provenance | Signed with cosign (keyless, from the release workflow); SBOM and build provenance attached |
| Tags | `X.Y.Z`, `X.Y` and `X` per release, `latest`, and the short commit SHA |
| User | UID and GID `1000`; a read-only root filesystem works |

Pin a release tag (`X.Y.Z`) in deployments; `X` follows compatible releases. Releases follow
[Semantic Versioning](https://semver.org); what counts as breaking is defined in
[CONTRIBUTING.md](../CONTRIBUTING.md#commits-and-releases).

To verify a release image's signature:

```sh
cosign verify ghcr.io/mintbluejelly/openwebui-mcp:X.Y.Z \
  --certificate-identity-regexp '^https://github\.com/MintBlueJelly/openwebui-mcp/\.github/workflows/release\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## Logs

| Line | Stream | Content |
| --- | --- | --- |
| Audit | stdout | One JSON line per call of a tool that is not read-only, whether it succeeded or was refused |
| Error | stderr | `tool <name> failed: …` for unexpected errors, `mcp: …` for protocol errors |
| Startup | stdout | `openwebui-mcp <version> on :<port>/mcp — mode=<mode> tools=<count> open_webui=<host> supported=<versions>` |

An audit line has these fields, in the order they appear in the line:

| Field | Present | Content |
| --- | --- | --- |
| `ts` | Always | The time, ISO 8601 in UTC |
| `audit` | Always | The tool name |
| `target`, `domain`, `kind`, `id`, `scope`, `base_hash` | When the tool has that argument | The argument's value; `base_hash` matches the preview that authorized the write |
| `paths` | When the result lists changes | The changed paths, e.g. `["TOP_K", "web.WEB_SEARCH_RESULT_COUNT"]` |
| `ok` | Always | `true`, or `false` on any error |
| `error` | When `ok` is `false` | The error message, scrubbed of key, token and URL-credential shapes, cut to 200 characters |

Audit lines never carry the values written. An error message can name keys, ids and URLs.
Read-only tools, `preview_change` and `check_connection` included, write no audit line.
