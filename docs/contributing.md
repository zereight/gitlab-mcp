# Contributing

Thanks for your interest in improving `@zereight/mcp-gitlab`! This page
explains how to set up the project locally, the conventions we follow, and
how to get your change merged.

> **Quick links**
>
> - [Open issues](https://github.com/zereight/gitlab-mcp/issues)
> - [Pull requests](https://github.com/zereight/gitlab-mcp/pulls)
> - [Source — `CONTRIBUTING.md`](https://github.com/zereight/gitlab-mcp/blob/main/CONTRIBUTING.md)
> - [Changelog](https://github.com/zereight/gitlab-mcp/blob/main/CHANGELOG.md)
> - [Code of Conduct](https://github.com/zereight/gitlab-mcp/blob/main/CODE_OF_CONDUCT.md)
> - [Security policy](https://github.com/zereight/gitlab-mcp/blob/main/SECURITY.md)

---

## Ways to contribute

- **Report a bug** — open a [GitHub issue](https://github.com/zereight/gitlab-mcp/issues/new) with steps to reproduce, the client you're using (Claude Code, VS Code, Cursor, etc.), the transport (stdio / SSE / streamable HTTP), and the relevant environment variables.
- **Request a feature** — open an issue describing the GitLab capability you want exposed and why it matters for your workflow.
- **Submit a fix or new tool** — fork the repo and open a pull request (details below).
- **Improve the docs** — this site is generated from `docs/`. PRs that clarify a setup guide, fix a broken link, or add a missing example are very welcome.

Bug fixes, documentation, and small improvements that do not change default
behavior can go in as a pull request without an issue.

**New tools, default behavior, auth/OAuth, and CI/workflow changes** need an
issue with the `approved` label first. Open the issue, wait for a maintainer
to add `approved`, then link it from the pull request. PRs in those areas
without an approved issue may be labeled `needs-approved-issue`.

If they are missing, maintainers should create these labels: `approved`,
`needs-approved-issue`, `needs-triage`, `external`, `no-changelog`.

## Development setup

### Prerequisites

| Tool           | Version              | Notes                                                                                                     |
| -------------- | -------------------- | --------------------------------------------------------------------------------------------------------- |
| Node.js        | version in `.nvmrc`  | Pinned in `.nvmrc`. Use `nvm use` to match.                                                               |
| npm            | bundled with Node 22 |                                                                                                           |
| Git            | any recent version   |                                                                                                           |
| Python 3.12+   | (only for docs)      | Required to preview the docs site. If `.venv-docs` was made with an older Python, run `make clean` first. |
| GitLab account | optional             | Needed only for live integration tests.                                                                   |

### Clone, install, build

```bash
git clone https://github.com/zereight/gitlab-mcp.git
cd gitlab-mcp
nvm use            # or: nvm install
npm install
npm run build      # compiles TypeScript to build/
```

### Run the server locally

```bash
# Personal Access Token (stdio transport, the default for local clients)
GITLAB_PERSONAL_ACCESS_TOKEN=glpat-xxxx \
GITLAB_API_URL=https://gitlab.com/api/v4 \
  node build/index.js
```

Watch mode for faster iteration:

```bash
npm run watch          # tsc --watch in one terminal
node build/index.js    # restart this as needed in another
```

Watch mode copies `oauth-consent.css` only at startup. After editing it, run
`npm run copy:css` before restarting the server.

See [Environment Variables](configuration/environment-variables.md) for the
complete list of flags the server understands.

## Project structure

```
.
├── index.ts                    # Main MCP server entry point — tool dispatch
├── config.ts                   # Env var + CLI argument parsing
├── schemas.ts                  # Zod schemas for every tool's input
├── tools/registry.ts           # allTools[]
├── tools/tool-policy.ts        # TOOLSET_DEFINITIONS (grouping), permission sets
├── auth-retry.ts               # OAuth token refresh on 401
├── oauth.ts                    # Local-browser OAuth2 flow
├── oauth-proxy.ts              # MCP OAuth proxy for remote clients
├── gitlab-client-pool.ts       # Dynamic API URL connection pool
├── stateless/                  # Multi-pod stateless OAuth helpers
├── utils/                      # Shared helpers (schema, tool-args, etc.)
├── test/                       # Mock + live test suites
├── docs/                       # MkDocs source — published to GitHub Pages
├── scripts/                    # Maintenance scripts (release, doc-gen)
├── changelog.d/                # Per-PR release notes; merged at release
└── .github/workflows/          # CI pipelines
```

When adding a new tool:

1. Define the input schema in `schemas.ts` — use `z.object({…}).describe(...)` on each field; the generated docs depend on those descriptions.
2. Register it in `tools/registry.ts` — add to `allTools` with a `name`, `description`, and `inputSchema`, then add the name to the appropriate `TOOLSET_DEFINITIONS` entry in `tools/tool-policy.ts`.
3. Implement the dispatch case in `index.ts` under the relevant `switch` block.
4. Add a test under `test/` that actually calls the tool (`callTool("name")` or equivalent).
5. Fork PRs can skip regenerating the [Tools Reference](tools/index.md) and [tool invocation coverage](reference/tool-coverage.md) (`make tools-docs`); a bot syncs them after merge (see below).

## Testing

```bash
npm run test:mock        # Fast unit + mock-server tests. Run these locally.
npm run test:consumer-smoke  # Pack + install smoke test (same as CI).
npm run test:all         # mock + live; live tests need a real GitLab token.
npm run test:schema      # JSON schema validation.
npm run test:oauth       # OAuth2 flow against the mock server.
npm run test:stateless   # Multi-pod / stateless OAuth helpers.
```

CI runs `test:mock`, `test:consumer-smoke`, and `npx tsc --noEmit` on every PR.
Make sure those pass locally before pushing.

### Live integration tests

```bash
GITLAB_PERSONAL_ACCESS_TOKEN=glpat-xxxx \
GITLAB_API_URL=https://gitlab.com/api/v4 \
  npm run test:live
```

Live tests touch a real GitLab instance — use a throwaway sandbox project,
not anything you care about.

## Code style

| Tool             | Command                | Purpose                      |
| ---------------- | ---------------------- | ---------------------------- |
| Prettier         | `npm run format`       | Formats `*.{js,ts,json,md}`. |
| Prettier (check) | `npm run format:check` | CI gate.                     |
| ESLint           | `npm run lint`         | TypeScript lint.             |
| ESLint (autofix) | `npm run lint:fix`     | Auto-fix where possible.     |
| TypeScript       | `npx tsc --noEmit`     | Type check.                  |

Conventions enforced by CI:

- **No stray `console.log`** in `*.ts` (test files are exempt). Use proper logging.
- **No `TODO` / `FIXME` / `XXX`** comments in committed code — open an issue instead.
- **Strict TypeScript** — `npm run build` emits with `tsconfig.build.json` (tests and scripts stay out of `build/`). `tsc --noEmit` still typechecks the full `tsconfig.json`, including tests.

## Submitting changes

1. **Branch** from `main`. Use a descriptive name:

   - `feat/<short-description>` for new features or new tools
   - `fix/<short-description>` for bug fixes
   - `docs/<short-description>` for docs-only changes
   - `chore/<short-description>` for refactors, deps, CI tweaks

2. **Commit messages** — short, present-tense, lowercase prefix matching the branch type:

   ```
   feat: add list_dependency_proxy_blobs tool
   fix: handle 429 rate-limit on get_merge_request
   docs: clarify OAuth redirect URI for Cursor
   ```

   We don't enforce Conventional Commits strictly, but the changelog
   generator (`npm run changelog`) groups commits by these prefixes.

3. **Changelog fragment** — add `changelog.d/<branch-with-dashes>.md` with a
   `### Added` / `### Changed` / `### Fixed` (or Deprecated, Removed, Security,
   Breaking changes) list item. The Changelog workflow fails the PR if that
   file is missing, unless the PR has the `no-changelog` label (use it when a
   user sees no change). See `changelog.d/README.md`.

4. **Pull request** — open against `main`. In the description, include:

   - **What** changed (one paragraph).
   - **Why** — link an issue if there is one.
   - **How tested** — which `npm test` commands ran, and any manual verification with a real MCP client (Claude Code, Cursor, etc.).
   - **Breaking changes** — call them out explicitly.

5. **CI must pass** — the PR workflow runs the mock test suite, type check, lint, Docker build, formatting check, and `npm audit`. Lint, Prettier, and production `npm audit` failures fail the job. Address all real failures; existing "warning" steps (e.g., the TODO grep) are informational.

6. **Review** — a maintainer will review. We try to respond within a few days. Small, focused PRs get merged fastest. Changes to permissions, auth, tokens, network, or default behavior need maintainer approval.

## Working with Claude Code

The repository includes what Claude Code needs to work on it:

- [`CLAUDE.md`](https://github.com/zereight/gitlab-mcp/blob/main/CLAUDE.md) has the commands, the code layout, and the rules that are easy to break.
- [`/review-pr <number>`](https://github.com/zereight/gitlab-mcp/blob/main/.claude/skills/review-pr/SKILL.md) reviews a pull request for behavior and security. You can run it on your own change before you ask for a review.

You do not need Claude to contribute. If Claude helped write a commit, keep the
`Co-Authored-By: Claude` trailer that Claude Code adds. You are responsible for
the change either way, so read it and test it before you open the pull request.

## Documentation contributions

This site is generated from `docs/` with
[MkDocs Material](https://squidfunk.github.io/mkdocs-material/).

```bash
make serve         # preview locally at http://127.0.0.1:8000/gitlab-mcp/
make build         # strict build (same as CI)
make tools-docs    # regenerate tool pages + docs/reference/tool-coverage.md
```

**When changing tools, schemas, or toolsets:**

The per-group [Tools Reference](tools/index.md) pages and
[tool invocation coverage](reference/tool-coverage.md) are **generated** from
`tools/registry.ts`, the Zod schemas, and the tests under `test/`. If your PR
comes from a fork, you don't need to regenerate them:

- On a PR from a fork, a generated-docs diff in the `docs-build` job is only a
  notice. It does not fail the job.
- After merge, the `tool-docs-sync.yml` workflow runs `npm run docs:tools` on
  `main` and, if the output changed, opens an `automation/tool-docs` PR as
  `github-actions[bot]`.

To preview the pages locally, run `make tools-docs`. For a PR from a branch
in this repository, `docs-build` still fails on drift, so commit the result.

The docs CI workflow regenerates the tool pages, then rebuilds and deploys
the site on every push to `main` that touches `docs/`, `mkdocs.yml`,
`requirements-docs.txt`, a `.ts` file, `test/`, or `package.json` /
`package-lock.json`.

**Hosted site (maintainers, one-time):** GitHub Pages must use
**Build and deployment → Source: GitHub Actions**, not deploy from `main`.
See [GitHub Pages Setup](reference/github-pages-setup.md) for details and
verification steps.

**When changing prose docs:**

Just edit the markdown under `docs/` and run `make serve` to preview.
`mkdocs build --strict` (run by CI) will fail on broken internal links, so
keep cross-references accurate.

## Release process

Stable releases ship weekly, every Tuesday at 18:55 US Eastern, when something
user-facing has merged since the last release. Security fixes and fixes for
outages or severe regressions ship as out-of-band hotfixes. A PR merged to
`main` ships in the next release that is actually cut once it meets the
[stable-release conditions](https://github.com/zereight/gitlab-mcp/blob/main/RELEASING.md#what-goes-into-a-stable-release)
(reviewed PR, green CI, maintainer approval where required).

Releases are cut by maintainers via `scripts/release.sh` and published to npm
via the `npm-publish.yml` workflow, plus Docker Hub, the MCP Registry, and the
MCP Bundle. The script opens a `chore(release): vX.Y.Z` release PR, merges it
once CI passes and CodeRabbit approves, and then tags the merge commit. Leave
`release/v*` branches and release PRs alone. External contributors don't need
to do anything for release — the maintainer will handle versioning and the
changelog. See
[`RELEASING.md`](https://github.com/zereight/gitlab-mcp/blob/main/RELEASING.md)
for the full process, approval rules, and supported versions.

## Getting help

- **Questions about usage** — open a [GitHub Discussion](https://github.com/zereight/gitlab-mcp/discussions) or a discussion-style issue.
- **Security reports** — use [GitHub private vulnerability reporting](https://github.com/zereight/gitlab-mcp/security/advisories/new), as described in [SECURITY.md](https://github.com/zereight/gitlab-mcp/blob/main/SECURITY.md). Do not open a public issue.
- **Conduct** — see [CODE_OF_CONDUCT.md](https://github.com/zereight/gitlab-mcp/blob/main/CODE_OF_CONDUCT.md). Report privately through the same GitHub advisory form.

Thanks for contributing!
