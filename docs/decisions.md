# Decisions

Why the server is built the way it is, and what was considered instead. Each entry is current; a
reversed decision is rewritten, not appended. How these were reached is in
[how-this-was-built.md](how-this-was-built.md); the security reasoning in detail is in
[security.md](security.md).

## 1. Hand-written tools, not generated from the API

- **Decision:** 28 tools written by hand against Open WebUI's admin routers.
- **Why:** each write needs logic an API description cannot carry: read before write, secret
  restore, refusals, previews.
- **Rejected:** generating tools from Open WebUI's OpenAPI description. It is served only in
  development mode, covers about 580 routes including chats and inference, and would pass whole-form
  writes and secrets through unchanged.
  [TETRA-2023/open-webui-mcp](https://github.com/TETRA-2023/open-webui-mcp), generated from that
  description with FastMCP, exposes 317 tools after its own route filter, chat routes among them.
  Terraform providers trail Open WebUI by several minor versions and have no agent in the loop.

## 2. TypeScript

- **Decision:** TypeScript on Node 24, with the MCP TypeScript SDK v2 and zod schemas.
- **Why:** tool inputs are typed at compile time, the server needs two runtime packages, and the
  author reads TypeScript most easily.
- **Rejected:** Python with FastMCP. Its built-in tool search was the main draw, but in 2026 the
  official SDK renamed FastMCP, FastMCP moved from 3 to 4, and the SDK moved to an HTTP client the
  usual mocking libraries do not support.

## 3. Stateless HTTP, no build step

- **Decision:** streamable HTTP without sessions; Node runs the `.ts` sources directly.
- **Why:** gateways open a fresh session for every health check, so session state would only leak;
  without a build, the image runs exactly the sources that were reviewed.
- **Rejected:** stdio (one client, no multiplexing), sessionful HTTP, a compile step.

## 4. One admin key of a dedicated account

- **Decision:** the server acts with the API key of an Open WebUI account created for it.
- **Why:** Open WebUI has no scoped keys, and its admin endpoints need an admin. A dedicated
  account keeps the primary admin out of reach and makes the server's changes attributable.
- **Rejected:** the operator's own key; minting Open WebUI session tokens, which needs the
  instance's signing secret and could impersonate anyone; trusted-header sign-in, which changes how
  the whole instance authenticates. Acting with each caller's own credential is open as
  [#5](https://github.com/MintBlueJelly/openwebui-mcp/issues/5).

## 5. No authentication on `/mcp`

- **Decision:** the server does not authenticate its clients. It refuses requests whose `Origin`
  is not localhost or listed in `ALLOWED_ORIGINS`.
- **Why:** access belongs to the network boundary or to an authenticating gateway in front of it;
  a second identity system inside the server would duplicate one of them. The `Origin` check is a
  different matter: without it, any web page could reach a loopback `/mcp` through DNS rebinding,
  and the MCP specification requires it.
- **Rejected:** a built-in bearer token; checking `Host` too, which would break every gateway and
  sidecar that dials the server by service name while adding nothing against browsers, which
  always send `Origin` on a `POST`. [Operations](operations.md#restrict-access-to-mcp) shows how to
  restrict access.

## 6. A route allowlist, checked on the URL as sent

- **Decision:** every request must match `ALLOWED_ROUTES`; redirects are not followed.
- **Why:** what the server can reach is a finite list a reviewer can read, and nothing on it
  returns chats or messages.
- **Rejected:** a denylist, which would admit every route Open WebUI adds.

## 7. Redaction by name, a placeholder protocol, and secrets bound to their endpoint

- **Decision:** secret fields read as `"<redacted>"`; on write, `"<redacted>"` keeps the stored
  value and `""` clears it; new secret values are refused; a credential cannot follow its URL to
  another host, whatever identity a list item is matched by.
- **Why:** tuning settings never needs a secret's value, and an approver who sees a URL change
  should not unknowingly approve sending a key elsewhere.
- **Rejected:** returning secrets; detecting secrets by value shape alone, which misses ordinary
  tokens; restoring list items by position, which swaps keys when items are reordered.

## 8. Read, merge, write whole forms

- **Decision:** every update reads the current form, merges the change and writes it whole; patch
  endpoints get only the changed fields.
- **Why:** most admin endpoints reset any field a body omits.
- **Rejected:** writing every change through Open WebUI's config import, which skips the model-cache
  clears and engine reloads the dedicated endpoints perform.

## 9. A preview before every update

- **Decision:** update tools require the `base_hash` from `preview_change`, a hash of the state
  before and after the change.
- **Why:** client approval rules match tool names, not arguments, so a `dry_run` flag would still
  prompt; the preview puts the diff in the transcript before the approval prompt, and the hash
  refuses the write if the state changed in between or the arguments differ from the preview's.
- **Rejected:** a `dry_run` flag; an optional hash; a hash of the state alone, which let one
  preview authorize a different change, and every create.

## 10. Code only through `set_workspace_code`

- **Decision:** tool and function source changes only through one tool, whose preview flags risky
  constructs.
- **Why:** Open WebUI runs that code in its own process, outside every protection here; a separate
  tool lets clients gate it separately.
- **Rejected:** refusing code writes, which blocks real work; accepting source in the generic update
  tools.

## 11. Sign-in settings are refused

- **Decision:** API keys, MFA, OAuth, LDAP, signup, default role and group, JWT expiry and the
  instance URL cannot be changed through the server.
- **Why:** a wrong value locks people out or opens the instance.
- **Rejected:** allowing them behind the approval prompt.

## 12. Usage as aggregates; no chats or files

- **Decision:** usage and feedback are reported as counts and ratings; chats, messages and files
  are out of reach.
- **Why:** tuning configuration does not need anyone's conversations. This is a position, not a
  gap.
- **Rejected:** chat and file tools, which other Open WebUI MCP servers offer.

## 13. One supported Open WebUI release, followed quickly

- **Decision:** the server works only with the releases in `SUPPORTED_VERSIONS`, reads included.
  Each new Open WebUI release is tested automatically and added after review
  ([CONTRIBUTING](../CONTRIBUTING.md#support-a-new-open-webui-release)).
- **Why:** admin forms change between releases, even between patches, and releases add secret
  fields; an untested release could reset a field on write or expose a secret on read.
- **Rejected:** version ranges. Back-support for 0.11.4 was assessed: it would work without
  rollback for models, tools, functions and skills, without the group-members route, and with
  retrieval written as a whole form, and was not pursued. Releases before 0.10 keep configuration
  in one document, so a write would replace all of it.

## 14. Search mode is optional and off

- **Decision:** `TOOL_MODE=search` exposes only `search_tools` and `call_tool`.
- **Why:** some clients, often with local models, cannot defer tool schemas.
- **Rejected:** making it the default, which defeats approval rules keyed on tool names; leaving it
  out.

## 15. `verb_noun` tool names

- **Decision:** `get_settings`, `update_settings`, with a fixed verb set.
- **Why:** the most common convention among MCP servers, and a prefix such as `get_` selects the
  read-only tools in client rules.
- **Rejected:** `noun_verb`.

## 16. Biome, strict TypeScript

- **Decision:** Biome formats, lints and orders imports; `tsc --noEmit` in strict mode is the type
  gate.
- **Why:** one tool and one configuration, independent of the TypeScript compiler, and usable in
  plain JavaScript projects too.
- **Rejected:** Prettier with ESLint, two tools whose type-aware rules depend on the compiler's API;
  conventions without a tool.

## 17. release-please and SemVer, starting at 1.0.0

- **Decision:** Conventional Commits drive versions through a release pull request; the first
  release is 1.0.0.
- **Why:** deployments pin image tags and clients depend on tool names, so the version is a
  contract; the release pull request is a review point and writes the changelog.
- **Rejected:** a tag-only action, which would have published the first release as 0.0.1; calendar
  versions, which say nothing about compatibility.
