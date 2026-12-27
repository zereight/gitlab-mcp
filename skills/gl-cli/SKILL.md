---
name: gl-cli
description: Use GitLab from the terminal without registering an MCP server. Covers authenticating the zereight-mcp-gitlab CLI (PAT or OAuth device flow) and reading merge requests, diffs, discussions, issues, and pipelines. Use when the user asks about a GitLab MR/issue/pipeline and no GitLab MCP tools are available, or wants CLI-only setup.
---

# gl-cli

`zereight-mcp-gitlab` (alias `mcp-gitlab`) is both the MCP server and a GitLab CLI. Run it with a command and it prints the result and exits. No MCP client is involved.

Full guide: `docs/getting-started/cli-without-mcp.md`.

## 1. Check credentials first

Run `doctor` (never prints secrets) or `user whoami` before anything else:

```bash
zereight-mcp-gitlab doctor --probe
zereight-mcp-gitlab user whoami
```

- `doctor --probe` exits `0` / `user whoami` prints a user: credentials work, go to step 3.
- `Missing GitLab credentials` (exit 2) or `doctor` exits `1`: go to step 2.
- `401`: token expired or under-scoped, redo step 2.
- `command not found`: `npm install -g @zereight/mcp-gitlab` (or `brew install zereight/gitlab-mcp/zereight-mcp-gitlab`).

## 2. Authenticate (ask the user which option)

Never invent, guess, or echo a token. Ask the user to run the command themselves, since it needs their secret.

**A. Personal Access Token** (fastest; scope `read_api`, or `api` to write)

```bash
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN
export GITLAB_API_URL=https://gitlab.example.com/api/v4   # omit for gitlab.com
```

`GITLAB_PERSONAL_ACCESS_TOKEN_FILE` can point at a token file instead. The process reads it once at startup and trims surrounding whitespace. If `GITLAB_PERSONAL_ACCESS_TOKEN` is already non-empty, the file is ignored and a warning is written to stderr.

**B. OAuth device flow** (needs a GitLab OAuth application ID)

```bash
export GITLAB_OAUTH_CLIENT_ID=YOUR_APP_ID
zereight-mcp-gitlab auth        # open the printed URL, enter the code
export GITLAB_USE_OAUTH=true    # needed on every later CLI call
```

Do not pass the token with `--token`; arguments are visible in `ps`.

## 3. Read merge requests, issues, and pipelines

| Goal | Command |
| --- | --- |
| List open MRs | `mr list --project-id <path\|id> --state opened` |
| MR summary | `mr view --project-id <p> --mr-iid <n>` |
| Changed file paths only | `mr files --project-id <p> --mr-iid <n>` |
| Full diff | `mr diff --project-id <p> --mr-iid <n>` |
| Review threads | `mr discussions --project-id <p> --mr-iid <n>` |
| MR pipelines | `mr pipelines --project-id <p> --mr-iid <n>` |
| Approval state | `mr approvals --project-id <p> --mr-iid <n>` |
| List / view issues | `issue list --project-id <p> --state opened` / `issue view --project-id <p> --issue-iid <n>` |
| Your assigned issues | `issue mine` |
| Pipelines & job logs | `pipeline list --project-id <p>` / `pipeline jobs --project-id <p> --pipeline-id <id>` / `pipeline log --project-id <p> --job-id <id>` |
| List / view projects | `project list` / `project view --project-id <p>` |
| Generate MCP client config | `setup --cursor` (or `--claude`; dry-run by default) |
| Anything else | `tool <tool_name> --project-id <p> --args-json '{...}'` |

Prefix every command with `zereight-mcp-gitlab`. Add `--output json` when parsing the result. For large MRs use `mr files` first, then diff only the files you need. Run `zereight-mcp-gitlab --help` or `<group> --help` for the full command list.

## Required input resolution

Never use placeholders like `<project>` or `42` from this table in a real call.
If the project or MR number is missing, get it from the user, or discover it with `mr list` or `git remote -v`.

## Safety

- Default to read-only: `export GITLAB_PERMISSION_MODE=readonly`. Writes (`mr approve`, `mr merge`, `mr note`, `mr update`, `mr create`) are refused with exit 2.
- CLI runs follow the same tool exposure filters (`GITLAB_TOOLSETS`, `GITLAB_TOOLS`, `GITLAB_DENIED_TOOLS_REGEX`, `GITLAB_TOOL_POLICY_HIDDEN`) and per-tool masking policy (`GITLAB_MASKING_ENABLED=true`, including error masking) as MCP.
- Destructive commands and `GITLAB_TOOL_POLICY_APPROVE` tools need `--yes`. Only add it after the user confirms that exact action in the current message.
- Do not run `mr merge` or `mr approve` unless the user named that action.

## Not covered here

For the MCP tool catalog and workflows, use the `gitlab-mcp` skill. This skill is the CLI route only.
