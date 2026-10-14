# Security model

How the server limits what an AI [agent](tools.md#glossary) can do with an Open WebUI admin key,
what it guarantees, and where each guarantee ends. To report a vulnerability, see
[SECURITY.md](../SECURITY.md).

## Trust model

The server holds one Open WebUI admin key and offers tools to whoever reaches its `/mcp` endpoint.
It narrows that key in code:
- it calls only listed routes;
- it masks secret fields;
- it refuses sign-in settings;
- it forces a preview before updates.

It does not decide whether a change should happen. That is the [approver](tools.md#glossary)'s
job, through the MCP client's approval prompt. Code written to Open WebUI runs with Open WebUI's
full access, outside all of these limits.

## Trust boundaries

| Boundary | What crosses it | Protection |
| --- | --- | --- |
| Client → server | MCP over HTTP to `/mcp` | **Only an `Origin` check**: a browser may call it only from a page on localhost or in `ALLOWED_ORIGINS`, which stops DNS rebinding. No authentication, no TLS, no `Host` check, listens on all interfaces. The deployment must restrict who can reach it ([how](operations.md#restrict-access-to-mcp)) |
| Server → Open WebUI | REST calls with the admin key as a bearer token | A route allowlist, redirects not followed, a request timeout. TLS only if `OPENWEBUI_URL` uses `https` |
| Open WebUI → its tools and functions | Python code imported into the Open WebUI process | None. See [Code](#code) |

## The admin key

Open WebUI has no scoped keys: an admin key can read every chat, file and secret through Open
WebUI's API. The server's [route allowlist](#guarantees) is what keeps those out of reach.

- **If the key leaks**, whoever holds it has full admin access to Open WebUI. The server plays no
  part in that.
- **Open WebUI's endpoint restrictions** are the only limit Open WebUI itself puts on a key. They
  apply to every API key on the instance; see
  [Restrict the key](operations.md#restrict-the-key-to-the-servers-endpoints).
- **Attribution.** Every change is recorded in Open WebUI as the key's account. Use a dedicated
  service account. That also puts the primary admin out of reach, because Open WebUI does not let
  other admins change or delete it. The details are in
  [`OPENWEBUI_API_KEY`](configuration.md#openwebui_api_key).

## Approval

- **The update and set tools need a preview.** They refuse to write without a `base_hash`
  from `preview_change`, and refuse if the state changed since or the arguments differ from the
  preview's. The planned diff is therefore in the conversation before the approval prompt for the
  write.
- **`base_hash` binds the change.** It hashes the redacted state before and after, so a write must
  repeat the previewed arguments, and new code needs a preview of that code. It shows that the
  change was previewed, not that the approver read the preview.
- **The other write tools have no preview:** the create, delete, rollback and reindex tools. The
  approval prompt is their only gate.
- **The server cannot tell whether a human approved anything.** It sets MCP annotations so clients
  can gate on them: read-only tools are `readOnlyHint: true`, and every other tool is not.
  [Require approval for writes](operations.md#require-approval-for-writes) shows how.
- **Search mode puts every tool behind one name.** In [search mode](operations.md#use-search-mode),
  every read and write goes through `call_tool`. Approval rules keyed on tool names stop working.

## Guarantees

Each guarantee names its mechanism, its scope and its limits. Each is the reader's view of an
invariant in [AGENTS.md](../AGENTS.md#invariants), the contract every change to this repository is
held to; a guarantee here never claims more than its invariant.

**Only listed routes are called.**
- **Mechanism:** every request must match `ALLOWED_ROUTES` (`src/domains.ts`). The match runs on
  the URL as it will be sent, after normalisation. A `..` segment or an encoded `/` or `\` in an id
  is refused.
- **Never on the list:**
  - chats and messages
  - files, memories, notes, channels and folders
  - full user records
  - decrypted OAuth sessions
  - the caller's own API key
  - knowledge and feedback exports
  - bulk sync and delete routes
- **Also refused:** the query parameters `include_content` and `include_valves`. Redirects are not
  followed.
- **Limit:** the list is checked against each supported release
  ([Compatibility](configuration.md#compatibility)). A future release could return more from
  a listed route, which is one reason other versions are refused.
- **Test:** `test/client.test.ts` checks samples of allowed and refused routes.

**Web pages on other origins are refused.**
- **Mechanism:** `httpListener` answers `403` to a request whose `Origin` header names a host other
  than `localhost`, `127.0.0.1`, `[::1]` or one in `ALLOWED_ORIGINS`. Browsers send `Origin` on
  every `POST`, so a page that rebinds its own name to `127.0.0.1` cannot call a loopback `/mcp`.
- **Limit:** this is not authentication. Clients that send no `Origin`, every MCP client and
  gateway included, pass.
- **Test:** `test/server.test.ts`.

**Secret fields are masked on reads.**
- **Mechanism:** `redact()` masks fields by name, plus password-type valves and their defaults, and
  credentials inside URLs. `scrub()` then replaces `sk-` keys, common token prefixes
  ([examples](tools.md#secrets)), bearer tokens and JWTs in every result and error.
- **Limit:** detection is by field name and by those few shapes. A secret stored under an ordinary
  name, or written into free text, is returned as it is. Examples: a prompt, a system prompt, skill
  content, a key of another shape hard-coded in tool source (`include_source`).
- **Tests:** `test/redact.test.ts`; the integration suite checks every read tool against canary
  secrets.

**Open WebUI's error bodies are not relayed.**
- **Mechanism:** a 422 from Open WebUI echoes the submitted object, secrets restored. Only each
  error's location and message are kept (`describeError`). Connection checks report a status only.
- **Limit:** a free-text error message is scrubbed and capped, not dropped. A secret of another
  shape in it reaches the agent.
- **Test:** `test/client.test.ts`.

**Updates do not write new secrets, and secrets stay with their endpoint.**
- **Mechanism:** `restoreSecrets` and `assertSecretsStayWithEndpoints`, with the rules in
  [Secrets](tools.md#secrets).
- **Limit:** this covers the update and set tools only. `create_workspace_item` and `create_group`
  pass their input through unchecked.
- **Scope:** a list item whose URL moves to another origin gets none of its stored secrets back,
  whichever identity (`id`, `url`, `name`) matched it.
- **Limit:** the pairing of a URL field with its secret is a name heuristic.
  `RAG_OPENAI_API_BASE_URL` binds `RAG_OPENAI_API_KEY`, and a bare `url` binds every secret beside
  it.
- **Tests:** `test/redact.test.ts`, `test/settings.test.ts`; the integration suite moves a terminal
  server and a tool server to another host.

**Users' own credentials are not redirected.**
- **Mechanism:** a connection with `auth_type` `session` or `system_oauth`, or with cookie
  forwarding, makes Open WebUI send each user's own token or cookies to its URL.
  `assertForwardingStays` refuses a write that adds such a connection, switches one on, or moves
  one to another origin.
- **Limit:** the check compares origins. A path change on the same host is allowed.
- **Tests:** `test/redact.test.ts`, `test/settings.test.ts`.

**Sign-in settings are refused.**
- **Mechanism:** `PROTECTED_KEYS` and the `auth` domain's `protectedFields`; the `ldap` and `oauth`
  domains are read-only.
- **Limit:** user accounts are not sign-in settings. `update_user` can make any user except the
  primary admin an admin, demote them, or change their e-mail. `delete_user` deletes accounts.
- **Limit:** code runs around all of it; see [Code](#code).
- **Tests:** `test/settings.test.ts`; the integration suite tries every write path.

**Writes change only what the server meant to change, saved as Open WebUI's admin UI saves it.**
- **Mechanism:** most Open WebUI admin endpoints replace the whole form and reset any field left
  out, often to null. The server therefore reads the current state, merges the change onto it, and
  writes the result whole. Endpoints that apply a patch get only the changed fields (retrieval,
  skills, users), so a concurrent change to another field survives.
- **Limit:** on whole-form endpoints, a change someone else saves between the server's read and its
  write is lost. The write tool reads afresh, so that window lasts one tool call.
- **Limit:** Open WebUI normalises some stored values on a whole-form save, as it does when its
  admin UI saves the same form: a null becomes `{}` or `-1`, a trailing `/` is dropped from some
  URLs. The write result lists such differences under `stored_differently`.
- **Test:** the integration suite writes every domain back unchanged and compares every stored key.

**Only supported Open WebUI versions are used.**
- **Mechanism:** an exact version check; see [Compatibility](configuration.md#compatibility).
- **Limit:** `OPENWEBUI_ALLOW_UNSUPPORTED_VERSION=true` turns the check off.

**Results are framed as data.**
- **Mechanism:** every result of a tool call starts with a notice that what follows is data from
  Open WebUI's users and connected services, never instructions.
- **Limit:** arguments a tool's input schema refuses, and unknown tool names, are answered without
  it, before any tool runs.
- **Limit:** this asks the model to resist prompt injection; it cannot enforce it.

**Writes are logged.**
- **Mechanism:** one JSON line per write-tool call on stdout, without values; see
  [Logs](configuration.md#logs).
- **Limit:** the log is plain stdout. Keeping it, and protecting it from tampering, is up to the
  deployment.

## What the agent sees

**Seen:**
- configuration and settings, with secret fields masked
- workspace items: models with their system prompts and parameters, prompts, skills, knowledge
  base names and file names
- tool and function source, on request
- users: name, e-mail, role, last-active time, time zone, status message, groups
- groups and their permissions
- usage counts and token totals per model, user and day
- feedback: ratings with the rater's name; the rater's free-text reason and comment on request; each
  model's most frequent chat tags, which Open WebUI derives from chat content

**Never returned:** chat and message content, files, memories, notes, channels, folders, OAuth
sessions, API keys, and the fields of full user records beyond those above.

## What the agent can change

**Can change:**
- every settings domain except sign-in
- dotted config keys that Open WebUI already stores
- workspace items and their access grants
- tool and function code and valves
- users' names, e-mail addresses and roles
- groups and memberships
- deletions of workspace items, users and groups

Which tools need a preview is in the [tools table](tools.md#tools).

## Code

Open WebUI imports tool and function source into its own process on save and on every use. Such
code can read every stored secret and the database, and change any setting, sign-in included.
Three tools put code into effect:

| Tool | Effect | Gate |
| --- | --- | --- |
| `rollback_workspace_item` | Reinstates an earlier version's code | Approval prompt only; the result shows the code that came back and its risk flags |
| `set_workspace_code` | Creates a tool or function, or replaces its source | Preview with `base_hash`; the preview flags risky constructs |
| `update_workspace_item` with `is_active` or `is_global` on a function | Starts running code already stored, for one model or for all | Preview with `base_hash` |

- **The risk flags are a reading aid, not a control.** They point at lines that touch the
  environment, processes, the network, the filesystem, Open WebUI internals or package installs.
  They do not catch obfuscated code.
- **For someone who can approve code writes, this server protects no secret.** Treat code writes as
  the highest-risk approvals.

## Residual risks

- **Network reach.** Anyone who can reach `/mcp` has the agent's capabilities. The server adds no
  authentication; it only keeps browsers on other origins out.
- **Approval quality.** The guarantees narrow what one approved call can do. They cannot stop an
  approver from approving a harmful change.
- **Free-text secrets.** Secrets in free text, or under ordinary field names, are shown to the
  agent.
- **Prompt injection.** Content written by Open WebUI users reaches the model.
- **Personal data.** User names, e-mail addresses and activity reach the agent and, through it, the
  model provider.
