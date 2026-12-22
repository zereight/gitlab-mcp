# Built with Claude

Contributors and the maintainer use Claude to work on this project. This page lists changes that shipped, with the pull request and the first release that has each one. Every pull request below contains at least one commit that names Claude as co-author.

As of 2026-12-22, 18 people have commits on `main` with Claude as co-author, 17 of them outside contributors. [See the commits](https://github.com/search?q=repo%3Azereight%2Fgitlab-mcp+%22Co-authored-by%3A+Claude%22&type=commits).

## Security

| Change                                                                                                                                                                    | Pull request                                            | Release |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------- |
| GitLab tokens no longer appear in debug and warning logs. With remote authorization or MCP OAuth on, almost every tool call used to log the full session, token included. | [#645](https://github.com/zereight/gitlab-mcp/pull/645) | 2.1.47  |
| OAuth `state` values come from a secure random source, and the callback page escapes the error it shows (CSRF and reflected XSS).                                         | [#381](https://github.com/zereight/gitlab-mcp/pull/381) | 2.0.34  |
| Per-session project allowlists, and a strict mode that refuses tools which cannot be limited to the allowed projects.                                                     | [#710](https://github.com/zereight/gitlab-mcp/pull/710) | 2.1.58  |

## Reliability

| Change                                                                                                                                                | Pull request                                              | Release |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------- |
| Idle Streamable HTTP sessions expire when the server uses its own token. Clients that left without closing their session used to fill `MAX_SESSIONS`. | [#976](https://github.com/zereight/gitlab-mcp/pull/976)   | 2.3.20  |
| `null` clears a field again in `update_group_iteration` and `update_environment`. It was removed before the request was sent.                         | [#1177](https://github.com/zereight/gitlab-mcp/pull/1177) | 3.1.4   |
| Approvals are detected when GitLab reports no approval rules.                                                                                         | [#641](https://github.com/zereight/gitlab-mcp/pull/641)   | 2.1.47  |

## New tools

| Change                                                                           | Pull request                                              | Release |
| -------------------------------------------------------------------------------- | --------------------------------------------------------- | ------- |
| `update_file_patch` edits a file with a patch instead of sending the whole file. | [#1073](https://github.com/zereight/gitlab-mcp/pull/1073) | 3.0.0   |
| `rebase_merge_request`                                                           | [#844](https://github.com/zereight/gitlab-mcp/pull/844)   | 2.3.0   |
| Pipeline schedule tools                                                          | [#677](https://github.com/zereight/gitlab-mcp/pull/677)   | 2.1.53  |

## Example: from a new tool to its edge cases

`update_file_patch` ([#1073](https://github.com/zereight/gitlab-mcp/pull/1073)) shows how the work goes after the first version. Follow-up commits in the same pull request, also written with Claude, fixed two ways it could damage a file:

- If the file was deleted after the tool read it, the tool created it again. It now sends one update tied to the commit it read, and GitLab refuses the update if the file changed or is gone.
- A line of text ending in `=======`, such as a heading underline, was taken for the patch divider. Markers now count only as whole lines.

Both fixes came with tests. One of the test files runs against a real GitLab project.

## Example: reviewing a pull request

A contributor moved six commit tools out of `index.ts` in [#1244](https://github.com/zereight/gitlab-mcp/pull/1244). Claude ran `main` and the branch against a recording mock GitLab server, with 14 calls in each of 4 configurations, and compared every outgoing request and result. They were identical, and a project outside the allowlist was still refused without a request. [Read the review](https://github.com/zereight/gitlab-mcp/pull/1244#pullrequestreview-6452239620).

The [`review-pr`](https://github.com/zereight/gitlab-mcp/blob/main/.claude/skills/review-pr/SKILL.md) skill describes the same method, and anyone can run it in Claude Code.

## Who decides

The maintainer decides what gets merged and released. Changes written with Claude go through the same tests and review as any other change.

This is an independent project. It is not affiliated with or endorsed by Anthropic.
