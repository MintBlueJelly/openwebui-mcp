# openwebui-mcp

[![Release](https://img.shields.io/github/v/release/MintBlueJelly/openwebui-mcp?sort=semver)](https://github.com/MintBlueJelly/openwebui-mcp/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/MintBlueJelly/openwebui-mcp/release.yml?branch=main&label=CI)](https://github.com/MintBlueJelly/openwebui-mcp/actions/workflows/release.yml)
[![Integration](https://img.shields.io/github/actions/workflow/status/MintBlueJelly/openwebui-mcp/integration.yml?branch=main&label=integration)](https://github.com/MintBlueJelly/openwebui-mcp/actions/workflows/integration.yml)
[![Open WebUI](https://img.shields.io/badge/Open%20WebUI-0.12.0-blue)](docs/configuration.md#compatibility)
[![Platforms](https://img.shields.io/badge/platforms-amd64%20%7C%20arm64-lightgrey)](docs/configuration.md#image)
[![License](https://img.shields.io/github/license/MintBlueJelly/openwebui-mcp)](LICENSE)

**The Open WebUI admin MCP server that cannot read your chats:** allowlisted routes, redacted
secrets, a preview before every write.

Let an AI agent audit and tune your [Open WebUI](https://github.com/open-webui/open-webui) — its
settings, models, prompts, tools, users and groups — without handing it your conversations, your
secrets or your sign-in settings.

## Ask your agent

> Why are my RAG answers poor? Check the retrieval settings and suggest changes.

> Which users have not signed in for 90 days, and which groups are they in?

> Add a maintenance banner for tonight at 22:00 UTC.

The last one, as it runs:

```text
agent → preview_change   target: settings · domain: banners
        banners: [] → [{ type: "warning", title: "Maintenance",
                         content: "Open WebUI restarts tonight at 22:00 UTC." }]
        base_hash: 6e12ff065d7cd651

agent → update_settings  domain: banners · base_hash: 6e12ff065d7cd651
        your client asks you to approve ✓
        changed: true
```

Had anyone changed the banners in between, or had the agent sent a different banner, the update
would have refused: `settings:banners changed since it was previewed, or these arguments differ
from the preview's …`.

## What it will not do

- **Read chats, messages or files.** It calls a fixed list of Open WebUI routes, and none returns
  a conversation. That is a choice, not a gap. [What the agent sees](docs/security.md#what-the-agent-sees)
- **Show or set secret values.** Keys read as `<redacted>`; new ones are entered in Open WebUI, and
  a key never follows its URL to another host. [Secrets](docs/tools.md#secrets)
- **Change sign-in settings:** signup, OAuth, LDAP, MFA, API keys, default roles.
  [Refusals](docs/tools.md#refusals)
- **Update without a preview.** Every update needs the `base_hash` from `preview_change`, and your
  client's approval prompt decides. Creates, deletes, rollbacks and reindexing go straight to that
  prompt.
  [Making a change](docs/tools.md#making-a-change)
- **Run against an untested Open WebUI release.** New releases are tested automatically and added
  after review. [Compatibility](docs/configuration.md#compatibility)

The exception, labelled as such: it can write tool and function code, which Open WebUI runs with
full access. [Code](docs/security.md#code)

## Quick start

You need a supported Open WebUI, the API key of a dedicated admin account
([how](docs/quickstart.md#1-create-a-service-account-and-key)), and an MCP client that asks before
running tools. Add the server next to Open WebUI in your `compose.yaml`:

```yaml
services:
  openwebui-mcp:
    image: ghcr.io/mintbluejelly/openwebui-mcp:1
    environment:
      OPENWEBUI_URL: http://open-webui:8080 # Open WebUI's service name and container port
      OPENWEBUI_API_KEY: ${OPENWEBUI_MCP_API_KEY}
    ports:
      - 127.0.0.1:8000:8000
```

`/mcp` has **no authentication**: keep it on loopback or behind a gateway
([how](docs/operations.md#restrict-access-to-mcp)). The [quick start](docs/quickstart.md) covers
`docker run`, Podman and a first change in about five minutes.

## Connect your client

| Client | Set-up |
| --- | --- |
| Claude Code | `claude mcp add --transport http --scope user openwebui http://127.0.0.1:8000/mcp` |
| Claude Desktop | In `claude_desktop_config.json`: `{"mcpServers": {"openwebui": {"command": "npx", "args": ["-y", "mcp-remote", "http://127.0.0.1:8000/mcp"]}}}`. Custom connectors need a public URL; `mcp-remote` bridges to a local one |
| Cursor | In `.cursor/mcp.json`: `{"mcpServers": {"openwebui": {"url": "http://127.0.0.1:8000/mcp"}}}` |
| VS Code | In `.vscode/mcp.json`: `{"servers": {"openwebui": {"type": "http", "url": "http://127.0.0.1:8000/mcp"}}}` |
| Open WebUI | Admin Panel › Settings › Integrations, External Tool Servers: add type **MCP (Streamable HTTP)** with `http://openwebui-mcp:8000/mcp`. Leave access unshared: a connection without access grants is admin-only, and the server acts with an admin key. Open WebUI asks before each tool call only with `ENABLE_TOOL_PERMISSIONS` on and the chat's tool approval mode set to `ask`; the admin in that chat is the approver |

## Documentation

| If you want to… | Read |
| --- | --- |
| Deploy it for the first time | [Quick start](docs/quickstart.md) |
| Configure, upgrade, restrict or troubleshoot it | [Operations](docs/operations.md), [Configuration reference](docs/configuration.md) |
| Know what your agent can do and why a change was refused | [Tools reference](docs/tools.md) |
| Decide whether to trust it with an admin key | [Security model](docs/security.md), [SECURITY.md](SECURITY.md) |
| Know why it is built this way | [Decisions](docs/decisions.md), [How this was built](docs/how-this-was-built.md) |
| Contribute or release | [CONTRIBUTING.md](CONTRIBUTING.md) |

## License

[MIT](LICENSE). To report a vulnerability, see [SECURITY.md](SECURITY.md).
