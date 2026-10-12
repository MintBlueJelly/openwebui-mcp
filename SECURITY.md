# Security policy

## Supported versions

Security fixes go into the latest release only. Upgrade to the newest `X.Y.Z` tag to receive them.

## Reporting a vulnerability

Report privately through GitHub:
[open a security advisory](https://github.com/MintBlueJelly/openwebui-mcp/security/advisories/new).
Do not open a public issue for a vulnerability.

Please include:

- the server version (image tag) and the Open WebUI version;
- the tool calls or requests that show the problem, with real secrets and personal data removed;
- what you expected and what happened.

This is a one-maintainer project: responses are best effort. Confirmed issues are fixed in a
release, and the advisory is published with it.

## Scope

- **In scope:** this server and its container image. Examples: a secret, chat or other excluded
  data reaching the agent; a refused setting that can be changed anyway; a route outside the
  allowlist being called; a write that resets data it should keep.
- **Out of scope:**
  - Open WebUI itself; report those to the [Open WebUI project](https://github.com/open-webui/open-webui/security).
  - Behaviour the [security model](docs/security.md) lists as a limit, such as code written through
    `set_workspace_code` running with full access, or `/mcp` having no authentication.
