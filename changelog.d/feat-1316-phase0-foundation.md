### Added

- Add `GITLAB_TOOL_PROFILE=micro` (`--tool-profile=micro`), a 12-tool profile with compacted schema descriptions (`2,799` `tools/list` tokens, `<= 3,200` ceiling, 11 tools in `readonly` mode) for small-context local LLMs with on-demand `discover_tools` expansion (#1316).
- Add human-in-the-loop approval modes via `GITLAB_APPROVAL_MODE` (`self-confirm`, `elicitation`, `webhook`) with `GITLAB_APPROVAL_WEBHOOK_URL`, `GITLAB_APPROVAL_WEBHOOK_SECRET` (`*_FILE`), `GITLAB_APPROVAL_TIMEOUT_MS`, fail-closed client capability checks, and `approvalMode`/`approvalStatus`/`approver` SIEM audit fields (#1316).
- Add mTLS client certificate support (`GITLAB_CLIENT_CERT_PATH`, `GITLAB_CLIENT_KEY_PATH`, `GITLAB_CLIENT_KEY_PASSPHRASE` / `*_FILE`) in `GitLabClientPool` with fail-fast startup validation, POSIX key permission warnings, and mTLS transport diagnostics (#1316).
- Add an opt-in, zero-native-dependency local state layer (`state/store.ts`, `GITLAB_MCP_STATE_DIR` / `--state-dir`) with `0700`/`0600` permissions, atomic writes, `MaskingEngine` hooks plus always-on built-in secret scrubbing before disk writes, and automatic disablement under `OAUTH_STATELESS_MODE=true` (#1316).
