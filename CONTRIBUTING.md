# Contributing

## Before you start

- [AGENTS.md](AGENTS.md) lists the invariants every change must keep, and the code layout.
- [docs/security.md](docs/security.md) explains why they exist; [docs/decisions.md](docs/decisions.md)
  records the design decisions and the alternatives rejected.
- [Code style](#code-style) and [Documentation](#documentation) below are the rules for changes.
- The code was written with an AI coding agent and reviewed at every step;
  [docs/how-this-was-built.md](docs/how-this-was-built.md) says how.

## Set up

You need the Node version that `engines` in `package.json` names, and Docker or Podman with
Compose for the integration tests.

```sh
npm ci
```

Node runs the `.ts` sources directly; there is no build step.

## Check

| Command | Does |
| --- | --- |
| `npm run check` | Everything CI checks: format, lint, imports, types, unit tests. Run it before every commit |
| `npm run format` | Formats, sorts imports and applies safe lint fixes in place |
| `npm run format:check` | Formatting only, no writes |
| `npm run lint` | Lint only |
| `npm run test:integration` | The integration suite (below) |

## Run locally

```sh
OPENWEBUI_URL=http://127.0.0.1:18080 OPENWEBUI_API_KEY=<sk-key> npm start
```

All variables are in the [configuration reference](docs/configuration.md#environment).

## Integration tests

The suite signs up the first admin, seeds canary secrets and a canary chat, and writes everywhere,
so it runs only against the throwaway Open WebUI in
[test/integration/compose.yaml](test/integration/compose.yaml):

```sh
docker compose -f test/integration/compose.yaml up -d   # or: podman compose …
npm run test:integration
docker compose -f test/integration/compose.yaml down -v
```

- **Fresh for a release.** State from earlier runs can hide first-write normalisations; reruns
  against the same container are fine otherwise.
- **Why the compose settings:** the embedding, reranker and speech settings keep Open WebUI from
  downloading models. The canary values are what the leak checks look for.
- **Candidates:** to run against a release that is not in `SUPPORTED_VERSIONS` yet, set
  `OWUI_IT_ALLOW_UNSUPPORTED=true`.
- **The round-trip test** writes every domain back unchanged and compares every stored key. It
  tolerates only numeric coercion and the default fills it lists (`FILLED`, `NULL_FILLED`), which
  the Open WebUI admin UI produces on every save too.
- **CI:** `.github/workflows/integration.yml` runs the suite. `release.yml` calls it on every push
  to `main` and every pull request, and a release waits for it; it also runs weekly and on demand.
  The suite drives the tools in-process, not the container image.

## Support a new Open WebUI release

New releases arrive on their own: Dependabot watches the image pinned in
`test/integration/compose.yaml` and opens a pull request when Open WebUI releases. The integration
workflow runs the suite against it as a candidate; the job summary says so.

A green candidate run is evidence, not support. To add the version:

1. **Diff the release against the supported one:** `backend/open_webui/routers/`, `models/`,
   `config.py` and `main.py`.
2. **Check every route in `ALLOWED_ROUTES` and every domain in `DOMAINS`** (`src/domains.ts`):
   - Did the path, the form fields, the write semantics (whole form or patch) or the response shape
     change?
   - Are there new secret fields, or secret fields whose names `SECRET_NAME` in `src/redact.ts`
     misses?
   - Are there new routes that return content under an allowed pattern?
   - Are there new sign-in settings for `PROTECTED_KEYS`, or new keys whose endpoint reloads
     something for `SIDE_EFFECT_KEYS`?
3. **Check the shapes the tools rely on:**
   - `src/tools/workspace/`: each adapter's state fields, update form, history paging and create
     defaults.
   - `src/tools/people.ts`: `USER_FIELDS` and the group export.
   - `src/tools/overview.ts`: `HIGHLIGHTS` keys, the connection-verify responses and their auth
     types.
   - `src/tools/usage.ts`: the analytics and evaluation responses.
4. **Update the code** and add the version to `SUPPORTED_VERSIONS`, in Dependabot's pull request.
5. **Update the documents** named in the [triggers](#documentation), and re-check the Open WebUI
   menu paths and setting names the documents quote (README client table, quick start, operations,
   configuration).
6. **Retitle the pull request** `feat: support Open WebUI X.Y.Z` before merging, so it releases.

## Pull requests

- **Fill in the [pull request template](.github/pull_request_template.md).**
- **Update the documents in the same pull request** ([Documentation](#documentation)).
- **Call out user-facing changes in the description:**
  - a tool's name, description, input schema or annotations
  - an environment variable
  - the audit-line format
  - an output a client parses

## Commits and releases

Versioning is [SemVer](https://semver.org), driven by
[Conventional Commits](https://www.conventionalcommits.org) through release-please.

- **CI:**
  - Every push to `main` and every pull request to it runs `biome ci`, the typecheck, the unit
    tests and the [integration suite](#integration-tests); pull requests also build the image for
    both platforms without pushing it.
  - Dependabot keeps the actions (pinned by commit SHA), npm dependencies, the base image digest
    and the integration-test image current. It skips major versions of `node` and `@types/node`:
    a Node major upgrade changes the runtime, so it is made by hand, together with `engines` in
    `package.json`.
- **Releases:**
  - On `main`, release-please keeps a release pull request open. It carries the next version, the
    changelog (`CHANGELOG.md`) and the version in `package.json`.
  - Merging it tags `vX.Y.Z` and creates a GitHub release.
  - The same run then checks out the tagged commit and builds the image for `linux/amd64` and
    `linux/arm64` with an SBOM and provenance, pushes it under the tags listed in [Image](docs/configuration.md#image), and signs
    it with cosign.
- **The release pull request's checks wait for approval.** GitHub Actions opens it, so GitHub
  holds its workflow runs until a maintainer approves them on the pull request. It changes only
  the changelog, `package.json`, `package-lock.json` and the release manifest, so it can be merged
  without them.
- **Repository setting:** "Allow GitHub Actions to create and approve pull requests" must be on.

The commit type decides the release:

| Commit | Release |
| --- | --- |
| `docs`, `chore`, `test`, `refactor`, `style`, `build`, `ci`, and any type not listed here | none on its own |
| `fix`, `perf`, `revert` | patch |
| `feat` | minor |
| any type with `!` (`feat!`, `fix!`), or a `BREAKING CHANGE:` footer | major |

Nothing checks commit messages automatically. Check the type before merging. Dependabot's prefixes
follow the table: runtime dependencies and the base image release a patch, everything else nothing.

- **Breaking** means anything a deployment or client depends on:
  - a tool removed or renamed
  - an incompatible input-schema change
  - an environment variable renamed or removed
  - an Open WebUI version dropped from `SUPPORTED_VERSIONS`
  - a stricter default
  - an incompatible change to the audit-line format
- **Adding support for a new Open WebUI version** is a `feat`.
- **A `Release-As: X.Y.Z` footer** pins the next version explicitly.

## Code style

Biome formats, lints and sorts imports (`biome.json`); `tsc --noEmit` in strict mode is the type
gate. The formatter decides layout (`biome.json`). These rules need judgement:

- **Strings are never broken to fit the width.** Tool descriptions and error messages stay single
  literals. A body that wraps from its `if`, `for` or `while` line gets braces.
- **TypeScript:** only erasable syntax (Node strips the types); explicit `.ts` import extensions
  and `import type`; exported functions declare their return type; no `any` and no non-null `!` in
  source. Narrow untyped JSON with the helpers in `src/values.ts`, not with casts.
- **Naming:** `camelCase`, `UPPER_SNAKE` for constant tables, `PascalCase` for types.
  `snake_case` only on the wire (Open WebUI fields, MCP argument and output keys), destructured to
  `camelCase` on entry.
- **Tool names are `verb_noun`, with a fixed verb set:** `get` (one), `list` (many), `check`,
  `preview` are read-only; `create`, `update` (deep-merged patch), `set` (keys, valves, code),
  `delete`, `rollback`, `reindex` write. Search mode's `search_tools` and `call_tool` are the only
  exceptions. Domains, kinds and dotted keys are arguments, never part of a name. Names stay within
  25 characters, because gateways prefix them (`test/server.test.ts` checks). Every tool carries
  annotations, and its description says when to use it and how it differs from its siblings.
- **Order is alphabetical unless it carries meaning:** where first match wins (`SIDE_EFFECT_KEYS`,
  `LEAKS`, which say so), where it is user-facing (`DOMAINS`, `TOOLS` and each tool array,
  `HIGHLIGHTS`, `RISK_SIGNALS`, zod schema keys) or a canonical shape (tool definitions:
  `name, title, description, input, annotations, run`). `ALLOWED_ROUTES` and `PROTECTED_KEYS` are
  sorted, and a test checks it.
- **Comments explain why, never what:** the failure avoided, the upstream quirk (named by endpoint
  and behaviour, never by upstream file or line), the tradeoff accepted. `/** */` documents a
  contract on an exported symbol or interface member; `//` is for everything else. No section
  banners, no `TODO` without an issue, no review-finding IDs.
- **Tests** for a module go in `test/<module>.test.ts`, in the order of the module, named as a
  present-tense claim ("redirects are not followed").
- **Publication hygiene:** nothing about the environments that run this server goes into the
  repository — code, comments, fixtures, documents or commit messages. No hosts, internal domains,
  IPs, local paths or production values; fixtures use `example.test`, `.invalid` and `127.0.0.1`.

## Documentation

Each document has one job, and each fact one home; every other mention links to it.

| Document | Holds |
| --- | --- |
| [README.md](README.md) | What it is, an example, what it does and does not do, quick start, client set-up |
| [docs/quickstart.md](docs/quickstart.md) | The first deployment, step by step |
| [docs/operations.md](docs/operations.md) | Tasks: restrict access, connect, approve, upgrade, rotate, troubleshoot |
| [docs/configuration.md](docs/configuration.md) | Reference: environment, endpoints, compatibility, image, logs |
| [docs/tools.md](docs/tools.md) | Reference: the tools, making a change, secrets, refusals, results, the glossary |
| [docs/security.md](docs/security.md) | The security model: trust boundaries, guarantees and their limits |
| [docs/decisions.md](docs/decisions.md) | Why it is built this way, and what was rejected |
| [docs/how-this-was-built.md](docs/how-this-was-built.md) | The method, the AI assistance and the review trail |
| [SECURITY.md](SECURITY.md) | Supported versions and private reporting |

- **Describe what the code on `main` does.** Planned work is an issue, not a sentence in a document.
- **Lists that code holds** (routes, keys, tools, versions) live in code; a document names the
  symbol and mirrors at most once.

**Triggers.** A change in the left column updates the documents on the right, in the same pull
request:

| Change | Update |
| --- | --- |
| Audit or startup log changed | [configuration.md § Logs](docs/configuration.md#logs) |
| CI or release process changed | [Commits and releases](#commits-and-releases) |
| Design decision taken or reversed | [decisions.md](docs/decisions.md) |
| Invariant added, changed or removed | [AGENTS.md § Invariants](AGENTS.md#invariants) and [security.md § Guarantees](docs/security.md#guarantees), in the same change |
| Endpoint, port, timeout or image property changed | [configuration.md](docs/configuration.md) |
| Environment variable added, renamed or removed | [configuration.md § Environment](docs/configuration.md#environment); the quick start if required |
| New way for code to take effect | [security.md § Code](docs/security.md#code), AGENTS invariant |
| Protected or side-effect key added | [tools.md § Refusals](docs/tools.md#refusals) if a new category |
| Route added to or removed from `ALLOWED_ROUTES` | [operations.md § Restrict the key](docs/operations.md#restrict-the-key-to-the-servers-endpoints) (check the prefix list); [security.md § What the agent sees](docs/security.md#what-the-agent-sees) if it returns new kinds of data |
| Secret, redaction or write rule changed | [tools.md § Secrets](docs/tools.md#secrets), [security.md § Guarantees](docs/security.md#guarantees), AGENTS invariants |
| Supported Open WebUI version added or dropped | [configuration.md § Compatibility](docs/configuration.md#compatibility), the README badge, `test/integration/compose.yaml` |
| Tool added, renamed or removed; its annotations or preview requirement changed | [tools.md § Tools](docs/tools.md#tools); [security.md](docs/security.md) if it reads new data, writes code or skips preview |
| Tool description or input schema changed | The pull request description (user-facing); tools.md if the one-line purpose changed |
