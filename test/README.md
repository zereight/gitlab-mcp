# GitLab MCP Test Suite

Tests live under `test/`. `npm test` is `npm run test:all`.

## npm scripts

Commands are the `scripts` entries in `package.json`.

| Script                             | What it runs                                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test` / `npm run test:all`    | `npm run build`, then `test:mock`, then `test:live`. Live checks skip (exit 0) when the token is unset. With a token but no `TEST_PROJECT_ID`, some live files still run: see [`test:live` environment](#testlive-environment).                                                                                   |
| `npm run test:mock`                | `bash scripts/run-mock-tests.sh`. Does not build. Suites that spawn `build/index.js` need a prior `npm run build`.                                                                                                                                                                                                |
| `npm run test:live`                | `node test/validate-api.js` (REST smoke check against a real GitLab), then `node --import tsx/esm --test --test-concurrency=1 test/live/*.test.ts` (MCP E2E against the same GitLab, one file at a time; spawns `build/index.js`, so build first). See [`test:live` environment](#testlive-environment).          |
| `npm run test:schema`              | `tsx test/schema-tests.ts`, then `tsx test/test-json-schema.ts`, then `node --import tsx/esm --test --experimental-test-isolation=none --test-concurrency=1` on `test/*-schema.test.ts`.                                                                                                                          |
| `npm run test:oauth`               | `tsx test/oauth-tests.ts`, then `node --import tsx/esm --test --experimental-test-isolation=none test/oauth-device-flow-tests.ts`.                                                                                                                                                                                |
| `npm run test:stateless`           | `npm run build`, then those seven files with `node --import tsx/esm --test --experimental-test-isolation=none`: `test/stateless/codec.test.ts`, `client-id.test.ts`, `callback-proxy.test.ts`, `session-id.test.ts`, `session-id-integration.test.ts`, `config-ttl.test.ts`, `consumed-proxy-code-cache.test.ts`. |
| `npm run test:mcp-oauth`           | `npm run build`, then `node --import tsx/esm --test test/mcp-oauth-tests.ts`.                                                                                                                                                                                                                                     |
| `npm run test:remote-auth`         | `npm run build`, then `node --import tsx/esm --test --experimental-test-isolation=none test/remote-auth-simple-test.ts`. Does not run `test/remote-auth-tests.ts`.                                                                                                                                                |
| `npm run test:list-merge-requests` | `npm run build`, then `tsx test/test-list-merge-requests.ts` (mock GitLab, `node:test`). `test:mock` also runs this file.                                                                                                                                                                                         |
| `npm run test:approvals`           | `npm run build`, then `tsx test/test-merge-request-approvals.ts`. Not part of `test:mock`. Needs `GITLAB_PERSONAL_ACCESS_TOKEN` or `GITLAB_TOKEN`, and `GITLAB_PROJECT_ID`. Optional: `MERGE_REQUEST_IID`, `GITLAB_API_URL` (default `https://gitlab.com/api/v4`).                                                |
| `npm run test:tools-list:update`   | `npm run build`, then rewrites `test/fixtures/tools-list.golden.jsonl` from the server output. See [Golden `tools/list` fixture](#golden-toolslist-fixture).                                                                                                                                                      |
| `npm run test:token-budget`        | `npm run build`, then `test/utils/token-budget.test.ts` and `test/tools-list-budget.test.ts`. `test:mock` also runs both. See [Startup handshake token budget](#startup-handshake-token-budget).                                                                                                                  |
| `npm run test:token-budget:update` | `npm run build`, then rewrites the measured numbers in `test/fixtures/tools-list-token-budget.json`. It never changes a ceiling and refuses to run when `CI` or `GITHUB_ACTIONS` is set.                                                                                                                          |
| `npm run test:consumer-smoke`      | `bash scripts/consumer-install-smoke.sh`. Packs the package, installs it in a temp app, and starts `zereight-mcp-gitlab` with a dummy token. Fails on module-load crashes. Does not compile; `build/` must already exist.                                                                                         |

### `test:mock` order

`scripts/run-mock-tests.sh` does four steps:

1. Parallel (`-P 4`) pure unit files. No MCP process. Each file: `node --import tsx/esm --test --experimental-test-isolation=none --test-concurrency=1`.
2. `node --import tsx/esm --test --experimental-test-isolation=none scripts/tool-coverage/coverage.test.ts scripts/release.test.ts`.
3. The remaining suites, one at a time (`-P 1`), same `node --test` command. The script calls this the server-spawning pass (port races and `node:test` IPC flakes). It is selected by filename, so some files here do not start a server.
4. `tsx test/oauth-tests.ts`.

Pass 1 matches, under `test/`, and still subject to the exclude list below:

- `test/utils/*.test.ts`
- `test/cli/*.test.ts`
- `*-schema.test.ts`
- `test/path-segment-encoding.test.ts`
- `test/nullish-tool-arguments-schema.test.ts`
- `test/stateless/codec.test.ts`, `client-id.test.ts`, `config-ttl.test.ts`, `session-id.test.ts`, `callback-proxy.test.ts`, `consumed-proxy-code-cache.test.ts`
- `test/oauth-startup.test.ts`, `test/deprecated-env.test.ts`, `test/oauth-scopes.test.ts`, `test/oauth-device-flow-tests.ts`
- `test/personal-access-token-file.test.ts`, `test/config-allowed-groups.test.ts`, `test/no-proxy-test.ts`

Pass 3 matches everything else under `test/` named `*.test.ts`, `test-*.ts`, `*-tests.ts`, or `*-test.ts`, except pass 1 paths and the exclude list.

`test:oauth` overlaps `test:mock` (`oauth-tests.ts` is step 4; `oauth-device-flow-tests.ts` is pass 1). `test:schema`'s `*-schema.test.ts` files are also pass 1. `schema-tests.ts` and `test-json-schema.ts` are only `test:schema`. `test:stateless`, `test:mcp-oauth`, `test:remote-auth`, and `test:list-merge-requests` re-run files that `test:mock` already runs.

## One file

Same command the mock runner uses:

```bash
node --import tsx/esm --test --experimental-test-isolation=none --test-concurrency=1 test/<file>
```

`test/oauth-tests.ts`, `test/schema-tests.ts`, and `test/test-json-schema.ts` are standalone scripts (`tsx test/<file>`), not `node --test` files. `npm run test:approvals` is the standalone runner for `test/test-merge-request-approvals.ts`.

## Layout

| Path                               | Role                                                                                                                                                                       |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/*.ts`                        | Most suites: `*.test.ts`, `test-*.ts`, `*-tests.ts`.                                                                                                                       |
| `test/utils/*.test.ts`             | Unit tests. Parallel pass.                                                                                                                                                 |
| `test/utils/mock-gitlab-server.ts` | In-process mock GitLab (`MockGitLabServer`, `findMockServerPort`). Not a test.                                                                                             |
| `test/utils/server-launcher.ts`    | Spawns `build/index.js` for `sse` and `streamable-http`. Not a test.                                                                                                       |
| `test/cli/*.test.ts`               | CLI unit tests. `test/cli/load-config-snapshot.ts` is a helper, not a test.                                                                                                |
| `test/server/*.test.ts`            | `metrics.test.ts`, `request-helpers.test.ts`, `version.test.ts`. Pass 3, because they are `*.test.ts` outside the parallel-pass paths.                                     |
| `test/stateless/*.test.ts`         | Stateless OAuth helpers. The six files named in pass 1 run in parallel; `session-id-integration.test.ts` is pass 3. `npm run test:stateless` runs all seven after a build. |
| `test/clients/`                    | MCP client helpers (`client.ts`, `stdio-client.ts`, `sse-client.ts`, `streamable-http-client.ts`, `custom-header-client.ts`). Not tests.                                   |
| `test/validate-api.js`             | `test:live` only.                                                                                                                                                          |
| `test/live/*.test.ts`              | Live MCP E2E. `test:live` only. Spawns `build/index.js` over stdio.                                                                                                        |

## Golden `tools/list` fixture

`test/tools-list-golden.test.ts` (pass 3) starts `build/index.js` over stdio four times: default config, `GITLAB_TOOLSETS=all`, and `all` with `GITLAB_PERMISSION_MODE=readonly` and `modify`. It compares the result with `test/fixtures/tools-list.golden.jsonl`, one line per tool in `all` order:

- `default`, `readonly`, `modify`: whether that configuration lists the tool
- `properties`, `required`: input property names and required fields
- `annotations`: the listed annotations
- `shape`: a hash of the input schema with description text removed

Description edits do not change the fixture. A refactor that moves code without changing behavior should leave it unchanged. If a change is meant to alter `tools/list` (a new parameter, a permission-mode change, a dependency bump that changes the generated schema), run `npm run test:tools-list:update` and commit the fixture with the change.

## Startup handshake token budget

`test/tools-list-budget.test.ts` (pass 3) starts `build/index.js` over stdio for four profiles: default, `GITLAB_TOOL_PROFILE=slim`, `GITLAB_PERMISSION_MODE=readonly`, and `GITLAB_TOOLSETS=all`. It counts the compact JSON of each raw handshake result (`initialize`, `tools/list`, `resources/list`, `resources/templates/list`, `prompts/list`) with the cl100k_base tokenizer from the `gpt-tokenizer` devDependency. Clients send this payload to the model in every session. The test fails when the handshake total or the `tools/list` tokens are over their ceiling, when the `tools/list` JSON is over its byte ceiling, or when the tool count leaves its band. Ceilings and the last measurement are in `test/fixtures/tools-list-token-budget.json`. The failure message lists the five largest tools.

The test fails closed when the tokenizer cannot load or does not count `"hello world"` as 2 tokens. There is no bytes / 4 fallback. `test/utils/token-budget.test.ts` (pass 1) covers the helper in `test/utils/token-budget.ts`.

Raise a ceiling only for an intended change, and give the reason in the PR. Run `npm run test:token-budget:update` to record the new measurement, then set the ceiling by hand about 10-13% above it. The test rejects a ceiling below the recorded measurement or more than 1.25x it.

## Mock GitLab server

Integration suites start `MockGitLabServer` on a free port (`findMockServerPort`), then point the server at `${mockUrl}/api/v4` with a fake token. Stdio suites spawn `node build/index.js` and send a JSON-RPC `tools/call`. HTTP suites use `launchServer` from `test/utils/server-launcher.ts` (`sse` or `streamable-http`) and a client under `test/clients/`. `addMockHandler` stubs a path relative to `/api/v4`. The suite stops the mock server when it finishes.

No live GitLab token is required for `test:mock`.

## Not selected by `test:mock`

`find` skips `test/clients/*`, `mock-gitlab-server.ts`, and `server-launcher.ts` (helpers), and `test/live/*` (needs a live GitLab; `npm run test:live` runs it).

It also skips these names. `oauth-tests.ts` is still step 4 of `test:mock` (`tsx test/oauth-tests.ts`). The others are not run by `test:mock`:

| File                                               | How to run it                                                                                                                 |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `test/schema-tests.ts`, `test/test-json-schema.ts` | `npm run test:schema`                                                                                                         |
| `test/test-merge-request-approvals.ts`             | `npm run test:approvals`                                                                                                      |
| `test/remote-auth-tests.ts`                        | Needs a live GitLab token and `TEST_PROJECT_ID`. No npm script. `test:remote-auth` runs `remote-auth-simple-test.ts` instead. |
| `test/test-all-transport-server.ts`                | Needs a live GitLab token and `TEST_PROJECT_ID`. No npm script.                                                               |

`test/validate-api.js` and `test/cli/load-config-snapshot.ts` do not match the `find` globs.

## `test:live` environment

`test/validate-api.js` and `test/live/*.test.ts` load `.env` via `dotenv`, then read:

| Variable                                                                      | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITLAB_TOKEN_TEST`, else `GITLAB_TOKEN`, else `GITLAB_PERSONAL_ACCESS_TOKEN` | Bearer token. If all are unset, both print a skip message and exit 0. The token is not printed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `TEST_PROJECT_ID`                                                             | The test project. If unset, `validate-api.js` and the live files that need this variable (8 of 27 now) skip and exit 0. `test/live/download-attachment-group-uploads.test.ts` also reads it, but only for its allowlist: it runs without it when `TEST_GROUP_ID` is set. The live files that declare `process.env.TEST_PROJECT_ID \|\| process.env.GITLAB_PROJECT_ID` (13 now, `test/live/update-default-branch-redaction.test.ts` among them) fall back to `GITLAB_PROJECT_ID`: with that set they run, and some write to that project. The other 5 need only a token. So with a token and `GITLAB_PROJECT_ID` set, 18 of the 27 files run without `TEST_PROJECT_ID`, and 19 when `TEST_GROUP_ID` is also set. |
| `TEST_ISSUE_IID`, else `E2E_ISSUE_IID`                                        | Optional. Only `test/live/time-tracking.test.ts` reads it: the issue whose time stats it changes and restores. If unset, that file creates and deletes a scratch issue.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `TEST_GROUP_ID`                                                               | Optional. A group the token can write to (numeric ID or full path). Read by `test/live/download-attachment-group-uploads.test.ts` (uploads a file) and by the group test in `test/live/list-variables-environment-scope.test.ts` (creates group variables). If unset, both skip.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `GITLAB_API_URL`                                                              | Optional. Default `https://gitlab.com`. Trimmed; trailing slashes removed; one trailing `/api/v4` removed; request URLs then append `/api/v4`. `https://gitlab.com` and `https://gitlab.com/api/v4` both hit `https://gitlab.com/api/v4/...`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

GitLab.com's Free-plan burst limit of 100 authenticated API requests a minute per user, with 5,000 an hour sustained, is in effect ([GitLab.com rate limits](https://docs.gitlab.com/user/gitlab_com/rate_limits/)). The general limits listed under that page's current rate limits, such as 2,000 authenticated API requests a minute and the per-endpoint limits, also still apply. This suite hits the tighter Free burst limit (429 with `ratelimit-name: burst_traffic_per_user_free_plan`), and the whole run shares one token (the spawned MCP servers too). On a 429, `validate-api.js` and the live files wait (Retry-After, else `RateLimit-Reset`, else 2^attempt s) and send again: at most 5 attempts, 30 s per sleep, 5 minutes of waiting in total. A tool result that GitLab rate-limited is retried at most 3 times (`test/live/rate-limit.ts`). Each retry waits the forwarded Retry-After, else the fallback for its retry number: 15 s for retry 1, 30 s for retries 2 and 3. So if retry 1 used Retry-After and retry 2 has none, retry 2 waits 30 s, not 15 s. An explicit non-429 status in the error text (`GitLab API error: 400`, for example) is not retried, even when the body says "Too Many Requests". `test/live/update-file-patch.test.ts` and `test/live/download-attachment-group-uploads.test.ts` also retry a GitLab outage (502, 503, 504, or a 400 saying `connections to all backends failing`) within the same bounds, by passing `retryOutage`. A request that failed this way may still have been carried out, so pass it only for reads, or for writes that are refused, or do no harm, when carried out twice. Any other response or error, including a successful response or an expected 404, is returned or propagated on the first attempt without retrying, and each wait prints one line to stderr.

`validate-api.js` checks, in order: project, issues, merge requests, branches, pipelines. If a pipeline comes back, also pipeline detail, jobs, and bridges. Then tags: the list (first 5) and, if the project has a tag, that tag, each parsed with `GitLabTagSchema` from `build/schemas.js`. This is read-only. It needs `npm run build` first, and reports FAILED if `build/schemas.js` cannot be loaded.

`test/live/issue-resource-events.test.ts` needs a token with `api` scope and a prior `npm run build`. In `TEST_PROJECT_ID` it creates the label `gitlab-mcp-e2e` once (later runs reuse it), creates one issue, adds and removes that label, and closes the issue. Then it starts `build/index.js` over stdio with `GITLAB_TOOLSETS=issues` and `GITLAB_PERMISSION_MODE=readonly` and checks the lean replies of `list_issue_label_events` and `list_issue_state_events`. At the end it deletes the issue. Deleting needs the Owner role; with a lower role the issue stays closed and the test prints one line. With a token and `TEST_PROJECT_ID` set, a failed setup step fails the test; it does not skip.

`test/live/time-tracking.test.ts` needs a token with `api` scope and a prior `npm run build`. It starts `build/index.js` over stdio with `GITLAB_TOOLSETS=issues,merge_requests` and `GITLAB_PERMISSION_MODE=modify`, and runs `set_time_estimate` and `add_spent_time` on an issue and on a merge request in `TEST_PROJECT_ID`: it sets an estimate, adds spent time with a summary, subtracts it with a negative duration, checks that GitLab rejects a total below zero and an invalid duration, and resets the estimate. The issue is `TEST_ISSUE_IID`, else `E2E_ISSUE_IID`, when set. Its estimate and total spent time are read first and put back at the end, even after a failed test; the time log rows and system notes stay. Without either variable it creates a scratch issue and deletes it at the end. Deleting needs the Owner role; with a lower role the issue stays open and the test prints one line. For the merge request it creates a scratch branch with one commit and opens a merge request from it; at the end it closes the merge request and deletes the branch. Nothing is merged. With a token and `TEST_PROJECT_ID` set, a failed setup step fails the test; it does not skip.

`test/live/download-attachment-group-uploads.test.ts` needs a token that can upload to `TEST_GROUP_ID` and a prior `npm run build`; it does not need `TEST_PROJECT_ID`. It creates one small text upload in the group (`POST /groups/:id/uploads`), then starts `build/index.js` over stdio three times with `GITLAB_TOOLSETS=users`, `GITLAB_PERMISSION_MODE=full`, `GITLAB_PROJECT_ID` empty, and a temporary `GITLAB_DOWNLOAD_DIR`: with no project scope (`download_attachment` with `group_id` saves the same bytes, also under `local_path`; `metadata_only` writes nothing; `project_id` with `group_id`, or neither, is rejected), with `GITLAB_ALLOWED_PROJECT_IDS` only (a project outside the allowlist is refused, the group upload still downloads), and with that allowlist plus `ENABLE_STRICT_PROJECT_SCOPE=true` (`group_id` is refused). The allowlist is `TEST_PROJECT_ID`, else project `1`; the server never requests it. At the end it deletes the upload (`DELETE /groups/:id/uploads/:secret/:filename`) and the temporary directories. If GitLab answers the upload with 403 (no access to the group) or 404 (unknown group), the tests that need it skip with the status and GitLab's message; the others still run. Any other failure, including 401 or a 429 or GitLab outage that outlasts the retries, fails the test. If the created upload's URL cannot be read, the test fails and prints the GitLab response to stderr so the upload can be deleted by hand.

`test/live/list-variables-environment-scope.test.ts` needs a token with `api` scope that can manage CI/CD variables, and a prior `npm run build`. It starts `build/index.js` over stdio with `GITLAB_TOOLSETS=variables` and `GITLAB_PERMISSION_MODE=readonly`. In `TEST_PROJECT_ID` (else `GITLAB_PROJECT_ID`) it creates two uniquely named variables over REST, one scoped to `production` and one to `staging`, calls `list_project_variables` with `filter.environment_scope = "production"`, and checks that only production-scoped variables come back. The group test does the same in `TEST_GROUP_ID` with `list_group_variables`. Group variables with an environment scope need GitLab Premium: a Free group stores the scope as `*`, and the group test then skips with that reason. It also skips when GitLab answers a group setup request with 400 or 403, whatever the group's tier (a token that cannot manage the group's variables gets 403, for example); any other failed group setup response fails the test. Each test then tries to delete its variables; a deletion that fails prints one line asking to delete the variable by hand and does not fail the test. A failed project setup step fails the test; it does not skip.

```bash
GITLAB_PERSONAL_ACCESS_TOKEN=glpat-xxxx \
GITLAB_API_URL=https://gitlab.com/api/v4 \
TEST_PROJECT_ID=<sandbox project id> \
  npm run test:live
```

Use a throwaway project.

## CI

[`.github/workflows/pr-test.yml`](../.github/workflows/pr-test.yml) (pull requests to `main`, and `workflow_dispatch`):

- `test`: `npm ci --ignore-scripts`, `npm run build`, `npm run check:runtime-deps`, `npm run test:consumer-smoke`, `npm run test:mock`, `npx tsc --noEmit`, `npm run lint`, `npm pack --dry-run`, `npm audit --production`.
- `integration-test`: `docker build` (not on draft PRs, unless dispatched).
- `code-quality`: `npx prettier --check "**/*.{js,ts,json,md}"`, plus warning greps for `console.log` and `TODO` / `FIXME` / `XXX`.
- `docs-build`: `npm run docs:tools` and a diff check on `docs/tools/` and `docs/reference/tool-coverage.md`, then `npm run check:skill-sync` and `mkdocs build --strict`. The diff check fails same-repo PRs and `workflow_dispatch` runs. On a fork PR it prints a notice and passes.

[`.github/workflows/tool-docs-sync.yml`](../.github/workflows/tool-docs-sync.yml) (`push` to `main`, and `workflow_dispatch`) runs `npm run docs:tools`. If the generated docs changed, it opens or updates an `automation/tool-docs` PR as `github-actions[bot]`. The job that runs repo code has a read-only token. The job that opens the PR only applies the generated patch.

[`.github/workflows/live-tests.yml`](../.github/workflows/live-tests.yml) (`push` to `main`, and `workflow_dispatch`) runs `npm run test:live` with `GITLAB_API_URL`, `GITLAB_TOKEN` (secret `GITLAB_TOKEN_TEST`), `GITLAB_PERSONAL_ACCESS_TOKEN`, `TEST_PROJECT_ID`, and `TEST_GROUP_ID` (secret `TEST_GROUP_ID`; while it is unset, the group upload file and the group variables test skip). It also sets `PROJECT_ID` and `GITLAB_PROJECT_ID` to that same project secret; `validate-api.js` does not read them.

[`.github/workflows/schema-test.yml`](../.github/workflows/schema-test.yml) (pull requests to `main`) runs `npm run test:schema`.

## Adding a test

`scripts/run-mock-tests.sh` only runs files its `find` selects. Name the file `*.test.ts`, `test-*.ts`, `*-tests.ts`, or `*-test.ts` under `test/`, and do not use a name in the exclude list above. A new pure unit test stays on the parallel pass if it is `test/utils/*.test.ts`, `test/cli/*.test.ts`, or `*-schema.test.ts`. Any other new match runs in the sequential pass. A name that matches none of those patterns is not run until the script's `find` is updated.

Tool counts in [tool invocation coverage](../docs/reference/tool-coverage.md) only when the test sends that tool through MCP. `scripts/tool-coverage/coverage.ts` (used by `scripts/generate-tool-coverage.ts`, which `npm run docs:tools` runs) counts a string-literal name in a `callTool*` call (`callTool`, `callToolJson`, `callToolAsync`, `client.callTool`), including `{ name }` only when that object is the first argument. It also counts `params.name` on an object whose `method` is `"tools/call"`, and `{ name }` on the argument right after a `"tools/call"` string. A bare name, a toolset filter, or `callTool(env, toolName)` does not count. `test/tool-description-quality.test.ts` is skipped by that scanner. `test/validate-api.js` (part of `test:live`) does not count. `npm run docs:tools` (`make tools-docs` runs that) regenerates it. A fork PR does not need to commit the result, because `tool-docs-sync.yml` syncs it on `main` after merge.
