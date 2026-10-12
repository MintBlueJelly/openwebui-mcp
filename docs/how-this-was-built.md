# How this was built

The author set the requirements, made the decisions recorded in [decisions.md](decisions.md) and
designed the quality process. An AI coding agent, Claude Code, wrote the code, tests and documents
under that direction, running Claude Opus 5.5, and Claude Fable 5.1 for the final documentation
pass. This page describes who did what, the method, and what the tests and reviews caught, because
the method says more about the code's reliability than the code alone.

## The author's part

- **The problem and the requirements.** An agent that audits and tunes a live Open WebUI. Before
  anything was built, the author had existing solutions surveyed and the effort of a custom server
  estimated. The scope: settings, workspace items, users and groups, and usage aggregates, with
  chats, messages and files out of reach. Live writes behind the client's approval prompt, a
  dedicated service account, and deletes allowed behind approval.
- **Decisions.** Each product question was put to the author with options and a recommendation, and
  the author chose, not always the recommended option. The author sent the first plan back with
  four challenges: agent guidance in AGENTS.md only, a comparison of Python and TypeScript, an
  optional tool-search mode for local models and many servers, and research on tool naming; the
  last three became decisions 2, 14 and 15. The mechanisms that enforce the requirements (decisions
  3, 5 to 9 and 11) are the agent's design, derived from Open WebUI's source; the author approved
  them and had the security review attack them.
- **Challenges.** The agent first recommended a range of supported Open WebUI versions, with reads
  allowed on any version. The author asked whether the limits should cover reads too and how
  scheduled tests would be triggered; the answer became decision 13. The author also found
  inconsistencies in the documents that the agent had missed, proposed the persona-based structure
  the documentation review then applied, and caught a tools reference that contradicted its own
  ordering rule.
- **Quality by process, not by line.** The author did not read every line of code. Quality rests
  on three things the author put in place: binding contracts (the invariants in
  [AGENTS.md](../AGENTS.md#invariants) and the [code style](../CONTRIBUTING.md#code-style)), tests
  that target the risk, and adversarial reviews in independent sessions, where it counts on a
  different or more capable model. The author commissioned each review, set its scope, depth and
  model, read the report, and decided which findings to act on and every design question it
  raised.

## Method

1. **Research before code.** Existing ways to manage Open WebUI from an agent were surveyed
   (generated MCP servers, partial servers, typed clients, Terraform providers, Open WebUI's own
   config export). None met the requirements in decision [1](decisions.md#1-hand-written-tools-not-generated-from-the-api).
2. **Specifications from source.** The request and response shapes of every route the server uses
   were read from Open WebUI's backend source at the supported release, not from its documentation,
   which describes the API as experimental.
3. **A spike before building on the SDK:** a minimal server checked that the MCP SDK's stateless
   mode answers the session-based handshake gateways use.
4. **Tests that target the risk.**
   - Unit tests against a recording fake of Open WebUI.
   - An integration suite against a throwaway Open WebUI that seeds canary secrets and a canary chat
     and fails if any of them appears in any tool output.
   - A round-trip test that writes every settings area back unchanged and checks that no stored
     value moved.
5. **Independent reviews** of the result, each in a fresh session with no access to the session
   that wrote the code and told to take nothing for granted; then fixes, then the next review.

## What the tests and reviews caught

The round-trip test caught two bugs before any review:
- writing the prompt-suggestions settings would have replaced "use the built-in suggestions" with
  an empty list, deleting them;
- connection settings were written with empty entries that had not been stored before.

**First security review.** Verdict: not ready. Five blocking defects, each reproduced by the
reviewer:
- a validation error from Open WebUI echoed the submitted form back, with the stored secrets the
  server had just restored into it;
- checking a connection that authenticates with the caller's session sent the server's admin key
  to that connection's URL;
- default values of plugin settings, often read from the environment, bypassed redaction;
- two connections to the same URL could have their keys swapped, while the preview showed no
  change;
- the release automation would have published a version the deployment did not expect.

Three high-severity findings followed:
- a stored credential followed its URL when only the URL was edited;
- memory limits were below the measured peak;
- other workloads on the same network could reach the unauthenticated endpoint; [operations.md](operations.md#restrict-access-to-mcp) shows how to restrict it.

It also raised seven medium and six low findings and eight design questions. All were fixed or
decided before the first commit, except one design note left as is: the server is rebuilt for each
request, at a memory cost within its limits.

Each code fix came with a test that reproduces the finding. One piece of advice was taken further
than suggested, following the author's earlier challenge: the version gate refuses reads as well as
writes on an untested release.

**Final security review**, on Claude Fable 5.1, after the fixes. Verdict: not ready, with one
blocking and one high-severity finding:
- a stored credential still followed a list item that carries an `id` (a terminal server, or a
  tool server once given one) to a new host; the first fix had covered items identified by their
  URL only;
- `/mcp` did not check `Origin`, so a web page could reach a server on loopback through DNS
  rebinding.

It confirmed the first review's fixes, failed in over a hundred attempts to get around the route
allowlist, and found no leak with a canary in every secret field of every admin form. Among its
medium findings: `base_hash` bound only the starting state, so one preview could authorize a
different change, or any create; and connection settings that older instances store by URL were
dropped by the next Ollama write. Every finding was fixed or decided before the first commit. The
`Host` check it also proposed was left out, for the reason in decision 5.

**Release workflow.** A local check after both reviews found that the image-signing step would
have failed: image references must be lowercase, and the repository owner's name is not.

**Style review.** Measured the code against established conventions, proposed baselines with
examples for the author to choose from, and introduced Biome and the rules in
[CONTRIBUTING](../CONTRIBUTING.md#code-style).

**Documentation review.** Checked every documented claim against the code, defined the readers,
and organised the documents by purpose.

## Limits

- The style and documentation reviews and the first security review ran on Claude Opus 5.5, the
  model that wrote the code, so they can share its blind spots. The final security review ran on
  Claude Fable 5.1.
- The reviews were AI reviews in independent sessions, not a third-party audit. What the security
  model guarantees, and where it stops, is in [security.md](security.md).
- The tests run against one Open WebUI release at a time; see
  [Compatibility](configuration.md#compatibility).

## Commits

The repository starts from a single commit containing the reviewed result; this page stands in for
the history before it. Commits carry no AI attribution trailers; this page is the disclosure.
