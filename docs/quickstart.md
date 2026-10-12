# Quick start

This walk-through connects an AI agent to your Open WebUI through this server. By the end, the agent
will have read your instance's overview and made one change you approved: a banner, added and
removed again. It takes about five minutes.

## Before you start

You need:

- **A supported Open WebUI version**, and an admin account on it. The supported versions are listed
  under [Compatibility](configuration.md#compatibility).
- **Docker or Podman**, on the host where Open WebUI runs or one that can reach it.
- **An MCP client** that prompts before running a tool. The examples use Claude Code; the README
  shows [other clients](../README.md#connect-your-client).

## 1. Create a service account and key

The server acts as one Open WebUI account. Give it a dedicated one, so its changes are attributed
to it and the primary admin stays out of its reach. (On a fresh instance, the first account you
create becomes the admin.)

1. Allow API keys. In Open WebUI, open Admin Panel › Settings › General, turn on **API Keys**, and
   save. Admins need no further permission; the per-user API-keys permission applies to non-admins
   only.
2. Create the account. In Admin Panel › Users, choose **Add User** with the role **admin**, for
   example `mcp@example.test`.
3. Create its key. Sign in as that user, open Settings › Account, and create an API key. Copy the
   `sk-…` value. An account holds one key; creating a new one replaces it.

What the key can and cannot do is described under
[`OPENWEBUI_API_KEY`](configuration.md#openwebui_api_key).

## 2. Start the server

The server must reach Open WebUI by a name that works **inside** its container, and on Open WebUI's
container port, `8080`. Publish the server's own port on loopback only: `/mcp` has no
authentication, and anyone who can reach it can use every tool.

**With Docker Compose** (recommended), add a service next to Open WebUI's in your `compose.yaml`
and run `docker compose up -d`. Compose puts both on one network, where `open-webui` is the name of
Open WebUI's service; use yours if it differs.

```yaml
services:
  openwebui-mcp:
    image: ghcr.io/mintbluejelly/openwebui-mcp:1
    environment:
      OPENWEBUI_URL: http://open-webui:8080
      OPENWEBUI_API_KEY: ${OPENWEBUI_MCP_API_KEY} # put the sk-… key in .env
    ports:
      - 127.0.0.1:8000:8000
    restart: unless-stopped
```

**With `docker run`,** attach the server to Open WebUI's network: Compose names it
`<project>_default` (`docker network ls` lists it). The default bridge network has no name
resolution, so a container name does not work there.

```sh
docker run -d --name openwebui-mcp --network <open-webui-network> \
  -p 127.0.0.1:8000:8000 \
  -e OPENWEBUI_URL=http://<open-webui-container>:8080 \
  -e OPENWEBUI_API_KEY=<sk-key> \
  ghcr.io/mintbluejelly/openwebui-mcp:1
```

**With Podman,** the default network has no name resolution either: create one
(`podman network create owui`) and start both containers with `--network owui`.

**If Open WebUI is not in a container,** leave out `--network` and set `OPENWEBUI_URL` to an
address of the host that the container can reach.

## 3. Check that it reaches Open WebUI

```sh
curl http://127.0.0.1:8000/health
curl -s http://127.0.0.1:8000/mcp -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_overview","arguments":{}}}'
```

`/health` answers `ok`; it never contacts Open WebUI. The second call does. Its answer is the
overview as text inside a protocol message, so its quotes are escaped: look for
`\"support\": \"supported\"` and `\"access\": \"ok\"`. If it says `unreachable` instead, the server
cannot reach Open WebUI under that name ([troubleshoot](operations.md#troubleshoot)); fix that
before connecting an agent.

## 4. Connect your client

```sh
claude mcp add --transport http --scope user openwebui http://127.0.0.1:8000/mcp
```

`--scope user` makes the server available in every directory. Start Claude Code and check with
`/mcp` that `openwebui` is connected.

## 5. Read the overview

Ask the agent:

> Give me an overview of my Open WebUI instance.

The agent calls `get_overview`. Approve it. The answer includes:
- the Open WebUI version and whether it is supported;
- counts of users, models and workspace items;
- key settings, such as the engines and default models;
- last week's usage.

Secret values never appear. Ask for a settings area that has one, for example "show me the
connection settings", and the key reads `<redacted>`.

## 6. Make and undo a change

Ask the agent:

> Add an info banner saying "Hello from openwebui-mcp". Keep any existing banners.

1. The agent reads the `banners` settings and calls `preview_change`. Its result shows the banner
   list before and after. Check that existing banners are still there.
2. The agent calls `update_settings` with the `base_hash` from the preview. Before you approve,
   compare its arguments with the preview.
3. Reload Open WebUI: the banner appears.

Then ask:

> Remove that banner again.

The same preview-then-update sequence runs. Approve it, and the banner is gone.

## Next steps

- [Restrict access to `/mcp`](operations.md#restrict-access-to-mcp) before anyone else can reach the
  host.
- [Require approval for writes](operations.md#require-approval-for-writes): allow the read-only
  tools, and keep prompting for the rest.
- See what the agent can do in the [tools reference](tools.md), and what it cannot in the
  [security model](security.md).
