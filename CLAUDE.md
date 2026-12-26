# CLAUDE.md

Guidance for Claude Code in this repository. Contributor rules are in
[CONTRIBUTING.md](CONTRIBUTING.md); release rules are in [RELEASING.md](RELEASING.md).

## What this is

`@zereight/mcp-gitlab` is an MCP server for the GitLab REST and GraphQL APIs, written in
TypeScript. It runs over stdio, SSE and Streamable HTTP, and also ships a CLI. Many users
run it with a token that can write to private projects, so auth and permission checks
matter more than convenience.

## Commands

```bash
npm install                # also builds, through "prepare"
npm run build              # compiles to build/
npx tsc --noEmit           # type-checks tests and scripts too
npm run lint
npm run format:check
npm run test:mock          # the full mock suite; takes over 10 minutes
npm run check:skill-sync   # skills/ matches the tool registry
npm run docs:tools         # regenerates docs/tools/ and the coverage page
```

Run one test file (run `npm run build` first, since many tests start `build/index.js`):

```bash
node --import tsx/esm --test --experimental-test-isolation=none test/utils/commit-tools.test.ts
```

`npm run test:live` changes data in a real GitLab project. Do not run it unless asked.

## Where things are

- `index.ts`: server setup and tool dispatch. It is being split into `tools/*.ts` (#516).
- `tools/registry.ts`: every tool, with its description and input schema.
- `tools/tool-policy.ts`: the toolset of each tool, and the `readOnlyTools`, `deleteTools` and
  `destructiveTools` sets that permission modes use.
- `tools/<group>.ts`: handlers for one group. `index.ts` passes shared dependencies in with
  `configure<Group>Tools()` and dispatches to `handle<Group>ToolCall()`.
- `schemas.ts`: Zod input and response schemas.
- `server/`, `auth/`, `stateless/`, `oauth*.ts`: transports, sessions and authentication.
- `test/`: mock tests. `test/live/` needs a real GitLab token.

## Rules that are easy to break

- **Project scope:** pass every project ID through `getEffectiveProjectId()`. It applies the
  project allowlist.
- **URL paths:** encode a single value, such as a project ID, with
  `encodeGitLabPathSegment()`. Use `encodeGitLabPath()` only where the slashes must stay in the
  URL. `encodeURIComponent()` does not reject `../`. Add new tool files to
  `test/path-segment-encoding.test.ts`.
- **Fetch in tool modules:** read the shared `fetch` at call time through `getFetch()`. It is
  replaced when the cookie file changes.
- **Permission modes:** a new tool that only reads goes in `readOnlyTools`. One that deletes or
  tears something down (delete, stop, cancel, unprotect) goes in both `deleteTools`, or
  `modify` mode will expose it, and `destructiveTools`, or the mock tests fail. A tool that
  can both read and delete or tear down, like `gitlab_api_request`, goes in `readOnlyTools`,
  `destructiveTools` and `MIXED_ACCESS_TOOLS`, but not in `deleteTools`, which would hide its
  reads too. Its handler must refuse writes in `readonly` mode and deletes and teardowns in
  `modify` mode, as `execute_graphql` does. `gitlab_api_request` is the documented exception:
  in `modify` it rejects only HTTP `DELETE`.
- **stdout:** in stdio mode it carries only JSON-RPC. Log through the logger, which writes to
  stderr. Do not add `console.log`.
- **Secrets:** never put tokens, cookies or `Authorization` headers in logs, errors, tests or
  fixtures.
- **READMEs:** a change to user-facing behavior goes in all four `README*.md` files.

## Before opening a pull request

1. For a bug, reproduce it on `main` first. Put the failing and the passing result in the
   pull request.
2. Run the type check, lint, format check and the tests for the files you changed.
3. Add `changelog.d/<branch-with-dashes>.md`, or ask for the `no-changelog` label when users
   see no change.
4. Keep the `Co-Authored-By: Claude` trailer on commits Claude helped write.

To review a pull request, use the [`review-pr`](.claude/skills/review-pr/SKILL.md) skill.
Merging, releasing and closing issues are the maintainer's decisions.
