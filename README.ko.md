<div align="center">

<img src="./assets/logo.png" alt="GitLab MCP" width="140">

# GitLab MCP Server

**에이전트 워크플로우에 최적화된 GitLab용 Model Context Protocol 서버 및 CLI.**
기본 40개 도구(전체 `297`개) · PAT, OAuth 및 원격 HTTP · 셀프호스트 GitLab 지원.

[![GitHub stars](https://badgen.net/github/stars/zereight/gitlab-mcp?icon=github&label=Star)](https://github.com/zereight/gitlab-mcp)
[![npm downloads](https://badgen.net/npm/dm/@zereight/mcp-gitlab)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![npm](https://img.shields.io/npm/v/@zereight/mcp-gitlab.svg)](https://www.npmjs.com/package/@zereight/mcp-gitlab)
[![GitHub License](https://badgen.net/github/license/zereight/gitlab-mcp)](https://github.com/zereight/gitlab-mcp/blob/main/LICENSE)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/zereight/gitlab-mcp/badge)](https://scorecard.dev/viewer/?uri=github.com/zereight/gitlab-mcp)
[![CodeQL](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/codeql.yml?query=branch%3Amain)
[![Live API Tests](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml/badge.svg?branch=main)](https://github.com/zereight/gitlab-mcp/actions/workflows/live-tests.yml?query=branch%3Amain)
[![Maintained with Claude](https://img.shields.io/badge/maintained_with-Claude-D97757)](#claude로-유지보수합니다)
[![Ask DeepWiki](https://img.shields.io/badge/DeepWiki-Ask-blue)](https://deepwiki.com/zereight/gitlab-mcp)
[![MCP Toplist](https://mcptoplist.com/badge/io.github.zereight%2Fgitlab-mcp.svg)](https://mcptoplist.com/server/io.github.zereight%2Fgitlab-mcp)
[![mcpindex](https://mcpindex.ai/api/v1/badge/io-github-zereight-gitlab-mcp)](https://mcpindex.ai/server/io-github-zereight-gitlab-mcp)

[English](./README.md) · [한국어](./README.ko.md) · [简体中文](./README.zh-CN.md) · [Português (Brasil)](./README.pt-BR.md)

[문서](https://zereight.github.io/gitlab-mcp/) · [설치](#설치) · [동작 방식](#동작-방식) · [원격 HTTP](#원격-http-및-셀프호스트) · [Skill + CLI](#skill--cli) · [설정](#설정) · [도구](#도구) · [FAQ](#faq)

<sub>머신 리더블 문서: [llms.txt](./llms.txt) · [llms-full.txt](./llms-full.txt) · 공식 MCP Registry: [`io.github.zereight/gitlab-mcp`](https://registry.modelcontextprotocol.io/?q=io.github.zereight%2Fgitlab-mcp)</sub>

</div>

<p align="center">
  <img src="./assets/demo.gif" alt="Claude Code listing merge requests and reading a failed pipeline job log through gitlab-mcp">
</p>

> [!TIP]
> **토큰 예산:** MCP 클라이언트는 세션 시작 때 `tools/list` 전체를 모델에 보냅니다. 기본값(**40개 도구**: `core` 38개 + `discover_tools` + `help`, 스키마 ~11k 토큰)을 유지하세요. 필요할 때 `discover_tools`로 이 세션에만 카테고리를 켜거나(`OAUTH_STATELESS_MODE=true`면 `GITLAB_TOOLSETS`로 유지), [Skill + CLI](#skill--cli)로 MCP 스키마 자체를 건너뛰세요. **`GITLAB_TOOLSETS=all`은 쓰지 마세요** — 거의 모든 도구를 올려 스키마만 ~66k 토큰입니다.

## 왜 GitLab MCP인가요?

| 이 MCP 없이 | 이 MCP로 |
| --- | --- |
| MR URL과 diff를 채팅에 붙여넣기 | `list_merge_request_changed_files` → 배치 `get_merge_request_file_diff` |
| GitLab UI에서 job 로그 찾기 | 페이지네이션과 함께 `get_pipeline_job_output` |
| 매 턴마다 프로젝트 경로를 다시 설명 | `project_id=group%2Fproject`, `merge_request_iid=123` |

- **기본은 가볍게, 필요할 때 297개 도구 확장** — 기본 40개(`core` 38개 + `discover_tools` + `help`)로 시작하고 CQRS식 묶음 없이 필요한 카테고리만 즉시 활성화합니다.
- **2단계 MR 리뷰** — 변경 파일 목록을 먼저 조회한 뒤 필요한 파일 diff만 묶어서 가져옵니다.
- **Agent Skill + CLI 내장** — [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) 워크플로우 가이드와 터미널 전체 페이로드 출력용 CLI를 MCP와 동등한 경로로 제공합니다.
- **유연한 인증과 전송 방식** — PAT, 로컬 OAuth2 브라우저/디바이스 플로우, MCP OAuth 프록시(Claude.ai), 요청별 원격 인증을 stdio 및 Streamable HTTP로 지원합니다.
- **셀프호스트 & JMESPath 지원** — 자체 호스팅 GitLab, mTLS, 프록시·동적 API URL 라우팅, 응답 마스킹, 선택적 `jmespath` 필터링(마스킹 활성화 시 마스킹 후 적용)을 지원합니다.

<details>
<summary><strong>비교 요약 및 <code>tools/list</code> 토큰 예산</strong> (2026-12-29 실측)</summary>

| | `@zereight/mcp-gitlab` | GitLab MCP A (커뮤니티 CQRS 방식) | GitLab 공식 MCP 서버 |
| --- | --- | --- | --- |
| **추천 대상** | AI 에이전트 워크플로우 | 엔터프라이즈 멀티 인스턴스 / 묶음 도구 | GitLab 내장, 별도 설치 불필요 |
| **도구 모델** | 297개: 툴셋 294개 + `execute_graphql` + `discover_tools` + `help` | ~50–60개 묶음 `browse_*` / `manage_*` 도구 | HTTP 헤더로 툴셋 선택 |
| **MR 리뷰** | 2단계 배치 diff | 구현마다 다름 | diff 포함 `get_merge_request` |
| **Node.js** | `>=20.0.0` | 주로 `>=24` | `mcp-remote` 경유 stdio 시 Node.js 20+ |
| **라이선스** | MIT | 구현마다 다름 | GitLab 일부 |

**`tools/list` 크기 (2026-12-29 실측):** 토큰 수는 compact JSON 기준 cl100k_base(`gpt-tokenizer`)으로 측정하며 `test/tools-list-budget.test.ts`(`npm run build && npm run test:mock`)가 검증합니다.

| 프로필 | 도구 수 | JSON 바이트 | `tools/list` 토큰 |
| --- | ---: | ---: | ---: |
| 기본 (`core` + `discover_tools` + `help`) | 40 | 49,809 | 10,816 |
| `GITLAB_TOOL_PROFILE=slim` | 39 | 48,801 | 10,599 |
| `GITLAB_TOOL_PROFILE=micro` | 12 | 13,139 | 2,803 |
| `GITLAB_TOOLSETS=all` (`execute_graphql` 및 명시 전용 `api` 제외) | 292 | 306,065 | 66,114 |

GitLab도 [공식 MCP 서버](https://docs.gitlab.com/user/model_context_protocol/mcp_server/)를 제공합니다(Free·Premium·Ultimate, GitLab 19.2에서 Free 확대·19.5 GA; GitLab.com은 최상위 그룹 Owner, Self-Managed/Dedicated는 인스턴스 관리자가 허용; HTTP `https://<gitlab.example.com>/api/v4/mcp` OAuth 2.0 DCR, stdio는 Node.js 20+ `mcp-remote`, `X-Gitlab-Enabled-Mcp-Server-Toolsets` 헤더로 툴셋 선택, 선택적 32자 접두사 `X-Gitlab-Mcp-Server-Tool-Name-Prefix`).

자세한 내용은 [비교 개요](./docs/comparison/index.md)와 [GitLab 공식 MCP 서버 상세 비교](./docs/comparison/official-gitlab-mcp.md)를 참고하세요.

</details>

## 설치

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in_Claude_Desktop-D97757?style=for-the-badge&logo=claude&logoColor=white)](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)
[![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=zereight.gitlab-mcp&config=eyJ0eXBlIjoic3RkaW8iLCJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB6ZXJlaWdodC9tY3AtZ2l0bGFiQGxhdGVzdCJdLCJlbnYiOnsiR0lUTEFCX1BFUlNPTkFMX0FDQ0VTU19UT0tFTiI6IiR7ZW52OkdJVExBQl9QRVJTT05BTF9BQ0NFU1NfVE9LRU59IiwiR0lUTEFCX0FQSV9VUkwiOiJodHRwczovL2dpdGxhYi5jb20vYXBpL3Y0In19)

`zereight-mcp-gitlab` 바이너리를 한 번 설치(Homebrew 또는 npm)하거나, `npx -y @zereight/mcp-gitlab@latest`로 바로 실행하세요:

```bash
# Homebrew
brew tap zereight/gitlab-mcp https://github.com/zereight/gitlab-mcp
brew install zereight/gitlab-mcp/zereight-mcp-gitlab

# npm
npm install -g @zereight/mcp-gitlab
```

토큰을 화면에 표시하지 않고 읽은 뒤 클라이언트에 등록하세요(전역 설치 없이 쓰려면 아래 명령의 `zereight-mcp-gitlab`을 `npx -y @zereight/mcp-gitlab@latest`로 바꾸세요):

```bash
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN

# Claude Code
claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab

# Codex
codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
```

**클라이언트 및 인증 가이드:** [Claude Code](./docs/clients/claude-code.md) · [VS Code](./docs/clients/vscode.md) · [GitHub Copilot](./docs/clients/copilot.md) · [Codex](./docs/clients/codex.md) · [Cursor](./docs/clients/cursor.md) · [JSON 클라이언트 (Droid / OpenClaw / OpenCode)](./docs/clients/json-clients.md) · [로컬 OAuth2](./docs/auth/oauth-setup.md) · [멀티 PAT 에이전트](./docs/auth/custom-agent-multiple-pat.md)

localhost 콜백 없이 OAuth를 쓰려면(SSO, 원격 셸, 백그라운드 클라이언트) `zereight-mcp-gitlab auth`를 실행한 뒤(GitLab 17.9+ 디바이스 플로우, 17.2–17.8은 `oauth2_device_grant_flow` 필요) `GITLAB_USE_OAUTH=true`로 서버를 시작하세요([디바이스 플로우 안내](./docs/auth/oauth-setup.md#standalone-device-flow-auth-command)).

### 에이전트용 붙여넣기 프롬프트

MCP 설정을 고칠 수 있는 에이전트에 그대로 붙여넣으세요:

```
이 워크스페이스에 GitLab MCP 서버(@zereight/mcp-gitlab)를 설치하세요.
바이너리: zereight-mcp-gitlab (npm i -g @zereight/mcp-gitlab, 또는 npx -y @zereight/mcp-gitlab@latest).
인증: GITLAB_PERSONAL_ACCESS_TOKEN 과 GITLAB_API_URL=https://gitlab.com/api/v4 (또는 GITLAB_USE_OAUTH=true).
로컬: claude mcp add gitlab --transport stdio --scope local --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
또는: codex mcp add gitlab --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" --env GITLAB_API_URL=https://gitlab.com/api/v4 -- zereight-mcp-gitlab
Cursor: README deeplink 또는 docs/clients/cursor.md.
원격 HTTP: 클라이언트를 https://mcp.example.com/mcp (Streamable HTTP)로 연결. Claude.ai는 그 호스트에 GITLAB_MCP_OAUTH가 필요합니다.
기본 목록: 40개 도구(core 38 + discover_tools + help). 확장은 discover_tools. GITLAB_TOOLSETS=all은 쓰지 마세요(스키마 ~66k 토큰). api toolset은 우회 위험을 받아들일 때만.
MCP 없는 동등 경로: npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill 와 zereight-mcp-gitlab CLI.
```

<details>
<summary><strong>추가 설치 옵션:</strong> Nix flake, <code>npx</code> 버전 고정, Claude Desktop <code>.mcpb</code>, CLI 인자</summary>

**바이너리 별칭:** 예제는 기존 `mcp-gitlab` 바이너리보다 이름 충돌 가능성이 낮은 `zereight-mcp-gitlab`을 사용합니다. MCP 클라이언트가 바이너리를 찾지 못하면 `which zereight-mcp-gitlab`의 절대 경로를 지정하세요.

**Nix flake:**

```nix
# flake.nix
inputs.gitlab-mcp.url = "github:zereight/gitlab-mcp";

# wherever you configure your MCP client:
command = lib.getExe inputs.gitlab-mcp.packages.${system}.default;
```

스토어 경로는 lock 파일에 고정되며 `nix flake update gitlab-mcp`으로 갱신합니다.

**전역 설치 없이 사용 (`npx` 버전 고정):** 직전 안정 릴리스로 고정해 실행하는 것을 권장합니다(예: `npx -y @zereight/mcp-gitlab@3.6.0`).

- `GITLAB_MASKING_ENABLED`를 사용한다면 `2.3.29` 이상(또는 `@latest`)을 쓰세요. 이전 버전은 GitLab에서 masked/hidden 처리된 CI/CD 변수 값을 평문으로 반환합니다.
- `GITLAB_APPROVAL_MODE=webhook` 또는 `--approval-mode=webhook`을 사용한다면 `3.6.1` 이상(또는 `@latest`)을 쓰세요. `3.6.0`은 마스킹이 꺼져 있을 때 `glagent-`, `glptt-`, `glimt-`, `glcbt-` 토큰을 가리지 않고 승인 웹훅의 `masked_args`로 보낼 수 있습니다.
- 항상 최신 안정 릴리스를 쓰려면 `npx -y @zereight/mcp-gitlab@latest`, 다음 릴리스 전 `main` 반영 수정을 시험하려면 프리릴리스 `npx -y @zereight/mcp-gitlab@next`(운영 환경 비권장)를 사용하세요. 시작 시 새 버전 알림은 `GITLAB_DISABLE_VERSION_CHECK=true`로 끌 수 있습니다.

**Claude Desktop 원클릭 번들 (`.mcpb`):** v2.3.1 이후 모든 GitHub 릴리스에 `gitlab-mcp.mcpb`([MCP Bundle](https://github.com/modelcontextprotocol/mcpb))가 포함됩니다. [최신 번들](https://github.com/zereight/gitlab-mcp/releases/latest/download/gitlab-mcp.mcpb)을 내려받아 Claude Desktop으로 열거나 **Settings → Extensions**로 드래그하세요. PAT를 민감 값으로 안전하게 저장하고 `GITLAB_API_URL`, `GITLAB_PERMISSION_MODE`, `GITLAB_TOOLSETS`, `GITLAB_MASKING_ENABLED`를 별도 Node.js/npm 설치 없이 설정할 수 있습니다. 소스에서 빌드하려면 `npm run pack:mcpb`를 실행하세요.

**CLI 인자 사용 (GitHub Copilot CLI 등 환경 변수 전달에 문제가 있는 클라이언트용):**

```json
{
  "mcpServers": {
    "gitlab": {
      "command": "zereight-mcp-gitlab",
      "args": ["--token=YOUR_GITLAB_TOKEN", "--api-url=https://gitlab.com/api/v4"],
      "tools": ["*"]
    }
  }
}
```

CLI 인자는 환경 변수보다 우선합니다. 주요 플래그: `--token`, `--api-url`, `--permission-mode` (`readonly` | `modify` | `full`), `--toolsets` (명시 시 기본 `core` 대체; `wiki`/`milestones`/`pipelines` 추가 시 기존 목록에 이어붙이기; `gitlab_api_request`는 `--toolsets=api` 필요), `--tools` (`validate_ci_lint,validate_project_ci_lint` 등 기존 목록에 추가), `--tool-profile` (`full` | `slim` | `micro`), `--disable-version-check=true`, `--masking-enabled=true`, `--masking-config`, `--masking-policy-file`, `--masking-workspace-dir`, `--download-dir`, `--compact-results=true`, `--compact-result-chars`, `--compact-tools`, `--list-summary-default=true`, `--enable-mcp-apps=true`, `--audit-log=true`, `--audit-log-file`, `--approval-mode` (`self-confirm` | `elicitation` | `webhook`), `--approval-webhook-url` / `--approval-webhook-secret` / `--approval-timeout-ms`, `--client-cert-path` / `--client-key-path` / `--client-key-passphrase`, `--state-dir`.

전체 플래그 표와 서브커맨드(`auth`, `setup`, `doctor`, Human CLI)는 [CLI 인자 가이드](./docs/getting-started/cli-arguments.md)를 참고하세요.

</details>

## 동작 방식

AI 클라이언트 실행 환경에 맞는 경로를 선택하세요:

| 경로 | 언제 | 인증 및 전송 |
| --- | --- | --- |
| **로컬 IDE** | 내 머신의 Cursor, Claude Code, Codex | `stdio` + PAT (`GITLAB_PERSONAL_ACCESS_TOKEN` / `*_FILE`) 또는 로컬 OAuth (`GITLAB_USE_OAUTH=true`) |
| **공유 HTTP** | 팀 / 멀티유저 셀프호스트 MCP | Streamable HTTP (`/mcp`) + `REMOTE_AUTHORIZATION=true` 또는 `GITLAB_MCP_OAUTH=true` |
| **Claude.ai** | Claude 웹 커넥터 / OAuth 지원 원격 클라이언트 | 공개 HTTPS Streamable HTTP + `GITLAB_MCP_OAUTH=true` |
| **Skill + CLI** | 터미널 전체 페이로드, MCP 스키마 0 | `zereight-mcp-gitlab` CLI + [`skills/gitlab-mcp/`](./skills/gitlab-mcp/) |

```text
로컬 IDE (stdio)   ──> zereight-mcp-gitlab ──> GitLab API (/api/v4)
                       └─ PAT, GITLAB_USE_OAUTH 또는 `zereight-mcp-gitlab auth`

공유 HTTP (/mcp)   ──> Streamable HTTP 서버
                       ├─ GITLAB_MCP_OAUTH=true     ──> 브라우저 OAuth ──> GitLab API
                       └─ REMOTE_AUTHORIZATION=true ──> 요청별 헤더    ──> GitLab API
                          (Private-Token > JOB-TOKEN > Authorization: Bearer)

터미널 (CLI)       ──> zereight-mcp-gitlab CLI ──> GitLab API (압축 없는 전체 출력)
```

## 원격 HTTP 및 셀프호스트

Streamable HTTP는 호스팅 및 팀 배포 환경의 1순위 옵션입니다. 클라이언트를 `/mcp` 엔드포인트로 연결하세요:

```json
{
  "mcpServers": {
    "gitlab": {
      "type": "http",
      "url": "https://mcp.example.com/mcp"
    }
  }
}
```

- **호스팅 / Claude.ai (자동 브라우저 로그인):** 서버에서 `GITLAB_MCP_OAUTH=true`를 활성화하세요.
- **멀티유저 요청별 토큰 헤더:** 서버에서 `REMOTE_AUTHORIZATION=true`를 활성화하세요.
- **멀티 파드 HPA 배포:** `OAUTH_STATELESS_MODE=true`와 공유 `OAUTH_STATELESS_SECRET`을 추가하세요([Stateless 모드](./docs/configuration/stateless-mode.md)).

`STREAMABLE_HTTP=true`일 때 서버 측 GitLab 자격 증명(`GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_JOB_TOKEN`, `GITLAB_AUTH_COOKIE_PATH`, `GITLAB_USE_OAUTH`)을 사용하려면 `REMOTE_AUTHORIZATION=true`, `GITLAB_MCP_OAUTH=true`, 또는 `STREAMABLE_HTTP_AUTH_TOKEN` 중 하나가 필요합니다.

> [!WARNING]
> **SSE(`SSE=true`)는 더 이상 권장되지 않으며(deprecated)** v4.0.0에서 제거됩니다. `STREAMABLE_HTTP=true`와 `STREAMABLE_HTTP_AUTH_TOKEN`을 사용하고 클라이언트를 `/mcp`로 전환하세요. 전환 절차는 [`SSE`](./docs/configuration/environment-variables.md#sse)를 참고하세요.

<details>
<summary><strong>MCP OAuth 프록시 (<code>GITLAB_MCP_OAUTH</code>)</strong> — Claude.ai 및 원격 OAuth 클라이언트</summary>

> **참고:** **서버/원격 배포 전용입니다.** 공개 HTTPS URL(`MCP_SERVER_URL`)이 필요합니다. 로컬 데스크톱 환경에서는 `GITLAB_USE_OAUTH=true`를 사용하세요.

서버가 OAuth 2.0 인가 서버 프록시로 동작합니다. 미인증 요청에 `401 + WWW-Authenticate`를 반환하면 클라이언트가 동적 클라이언트 등록(`POST /register`)과 GitLab 브라우저 OAuth 로그인을 자동으로 진행합니다.

**사전 준비:**

**사전 등록된 GitLab OAuth 애플리케이션**이 필요합니다(GitLab은 동적 등록 미검증 앱에 `mcp` 스코프만 허용하므로 REST API 호출이 불가능합니다).

1. GitLab → **Admin Area > Applications**(인스턴스 전체) 또는 **User Settings > Applications**(개인)로 이동합니다.
2. **Confidential** 체크 해제, 스코프 `api`, `read_api`, `read_user`(또는 `GITLAB_OAUTH_SCOPES`에 지정할 스코프), Redirect URI `{MCP_SERVER_URL}/callback`(콜백 프록시 모드 사용 시)으로 앱을 생성합니다.
3. **Application ID**를 복사해 `GITLAB_OAUTH_APP_ID`에 설정합니다.

**로컬 OAuth vs 원격 MCP OAuth 콜백:** `GITLAB_OAUTH_REDIRECT_URI`는 로컬 OAuth(`GITLAB_USE_OAUTH=true`) 전용이며 원격 MCP 클라이언트 콜백 URL을 덮어쓰지 않습니다. 동적 콜백 URL을 보내는 원격 클라이언트(Claude.ai, OpenCode, MCPJam)에서는 `GITLAB_OAUTH_CALLBACK_PROXY=true`를 켜면 GitLab에 `{MCP_SERVER_URL}/callback` 하나만 등록하면 됩니다([콜백 프록시 가이드](./docs/auth/oauth-callback-proxy.md)).

| 모드 | 활성화 변수 | 콜백 변수 | GitLab Redirect URI |
| --- | --- | --- | --- |
| 로컬 OAuth | `GITLAB_USE_OAUTH=true` | `GITLAB_OAUTH_REDIRECT_URI` | `http://127.0.0.1:8888/callback` (또는 로컬 콜백) |
| 원격 MCP OAuth | `GITLAB_MCP_OAUTH=true` | `GITLAB_OAUTH_CALLBACK_PROXY=true` | `{MCP_SERVER_URL}/callback` |

**환경 변수:**

| 변수 | 필수 | 설명 |
| --- | --- | --- |
| `GITLAB_MCP_OAUTH` | 예 | `true`로 설정해 활성화 |
| `GITLAB_OAUTH_APP_ID` | 예 | 사전 등록한 GitLab OAuth 앱의 Application ID |
| `MCP_SERVER_URL` | 예 | MCP 서버의 공개 HTTPS URL (`/mcp` Host/Origin 검사에도 허용됨; 로컬 테스트 시 [ngrok](https://ngrok.com) 활용) |
| `GITLAB_API_URL` | 예 | GitLab API 기본 URL (`user:pass@`를 넣지 마세요 — 요청 시 무시되며, 자격 증명 내 인코딩되지 않은 쉼표는 서버 시작을 중단합니다; 쉼표는 `%2C`로 인코딩) |
| `STREAMABLE_HTTP` | 예 | 반드시 `true` (SSE 미지원) |
| `GITLAB_OAUTH_CALLBACK_PROXY` | 아니오 | `true` 설정 시 서버 고정 `{MCP_SERVER_URL}/callback` URL 사용 |
| `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS` | 아니오 | 콜백 프록시 모드에서 허용할 클라이언트 콜백 URL (기본값: Claude, ChatGPT, Cursor, loopback; `defaults,<url>`로 추가 가능) |
| `GITLAB_OAUTH_SCOPES` | 아니오 | 요청할 GitLab 스코프(쉼표 구분, 예: `api,read_user`). 기본 요청 스코프는 `api`(유효 권한 모드가 `readonly`이면 `read_api`); 미설정 시 discovery 메타데이터의 `scopes_supported` 기본값은 `["api", "read_api", "read_user"]`입니다. |
| `GITLAB_OAUTH_ALLOWED_GROUPS` | 아니오 | 쉼표로 구분된 GitLab 그룹 전체 경로 — 해당 그룹(및 하위 그룹) 멤버만 서버 사용 허용(제거된 `GITLAB_ALLOWED_GROUPS` 대체) |
| `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR` | 아니오 | `POST /register`의 IP당 고정 1시간 한도 (기본 `20`/시간, 범위 `1`–`1000`; `/mcp` 및 GitLab API 한도와 별개) |
| `OAUTH_DISABLE_REFRESH_TOKEN` | 아니오 | `true` 설정 시 `refresh_token`을 제외하고 refresh grant를 `invalid_grant`로 거부해 액세스 토큰 만료(~2시간)마다 브라우저 재인증 유도. 표준 클라이언트용 재인증 정책이며 보안 경계는 아닙니다. 기존 토큰은 GitLab **User Settings → Applications → Authorized applications**에서 직접 폐기하세요. |
| `MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL` | 아니오 | 로컬 HTTP 개발 전용 (`true`) |

**Docker 실행:**

```bash
docker run -d \
  -e HOST=0.0.0.0 \
  -e STREAMABLE_HTTP=true \
  -e GITLAB_MCP_OAUTH=true \
  -e GITLAB_OAUTH_CALLBACK_PROXY=true \
  -e GITLAB_OAUTH_APP_ID="your-gitlab-oauth-app-client-id" \
  -e GITLAB_API_URL="https://gitlab.example.com/api/v4" \
  -e MCP_SERVER_URL="https://your-mcp-server.example.com" \
  -p 3000:3002 \
  zereight050/gitlab-mcp
```

**로컬 HTTP 개발:**

```bash
MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=true \
STREAMABLE_HTTP=true \
GITLAB_MCP_OAUTH=true \
GITLAB_OAUTH_APP_ID=your-gitlab-oauth-app-client-id \
MCP_SERVER_URL=http://localhost:3002 \
GITLAB_API_URL=https://gitlab.com/api/v4 \
node build/index.js
```

> **`Unregistered redirect_uri` 문제 해결:** 브라우저 URL의 `redirect_uri`를 확인하세요. `http://127.0.0.1:xxxxx/.../callback` 같은 클라이언트 콜백을 가리킨다면 `GITLAB_OAUTH_CALLBACK_PROXY=true`를 설정하세요 — `GITLAB_OAUTH_REDIRECT_URI`를 바꾸지 마세요.

**참고:**
- Streamable HTTP 전송에서만 동작합니다(`SSE=true`와 호환되지 않음). 세션은 완전히 격리되며 `SESSION_TIMEOUT_SECONDS`, `MAX_REQUESTS_PER_MINUTE`, `MAX_SESSIONS` 한도를 공유합니다.
- **헤더 인증 fallback:** `Private-Token` 또는 `JOB-TOKEN` 헤더가 있으면 OAuth 검증을 건너뛰고 해당 토큰을 세션에 직접 사용하므로 같은 인스턴스에서 PAT·CI job token과 OAuth를 병행할 수 있습니다. `Authorization: Bearer`는 항상 OAuth 토큰으로 처리되므로 PAT 헤더 인증에는 `Private-Token`을 사용하세요.

</details>

<details>
<summary><strong>원격 인증 (<code>REMOTE_AUTHORIZATION</code>)</strong> — 멀티유저 HTTP 헤더 전달</summary>

> **참고:** **서버/원격 배포 전용입니다.** 각 호출자가 자신의 GitLab 토큰을 HTTP 헤더로 직접 전달하며 OAuth 플로우를 거치지 않습니다.

**헤더 우선순위:** `Private-Token` > `JOB-TOKEN` > `Authorization: Bearer`

| 변수 | 필수 | 설명 |
| --- | --- | --- |
| `REMOTE_AUTHORIZATION` | 예 | `true`로 설정해 활성화 |
| `STREAMABLE_HTTP` | 예 | 반드시 `true` (SSE와 호환되지 않음) |
| `ENABLE_DYNAMIC_API_URL` | 아니오 | `X-GitLab-API-URL` 헤더로 요청별 GitLab URL 허용 |
| `GITLAB_ALLOWED_HOSTS` | 아니오 | 쉼표로 구분된 허용 `X-GitLab-API-URL` 호스트(`GITLAB_API_URL` 호스트는 항상 허용). REST 호출 및 다운로드(릴리스 에셋, 잡 아티팩트, 첨부파일) 리다이렉트 대상으로도 신뢰됩니다. 사설 네트워크 호스트나 SSO 뒤에서 401이 날 때 SSO/OIDC 로그인 호스트를 등록하세요([상세](./docs/configuration/environment-variables.md#single-sign-on-redirects)). **목록의 호스트에는 토큰, 쿠키, 요청 본문이 전달되므로 완전히 신뢰하는 호스트만 등록하세요.** |
| `GITLAB_ALLOW_UNAUTHENTICATED_TOOL_DISCOVERY` | 아니오 | 게이트웨이/관리 UI가 토큰 없이 `initialize`, `notifications/initialized`, `tools/list`, `server/discover`만 조회하도록 허용(도구 실행은 여전히 인증 필요). 도구 목록 노출이 안전한 경우에만 켜세요. |
| `MCP_SERVER_URL` / `MCP_ALLOWED_HOSTS` / `MCP_ALLOWED_ORIGINS` | 아니오 | DNS rebinding 방어를 위한 공개 `/mcp` 호스트/오리진 허용 목록 |
| `MCP_TRUST_PROXY` | 아니오 | 신뢰할 수 있는 리버스 프록시 뒤에서 Express `trust proxy` 활성화(`Forwarded` / `X-Forwarded-*`로 공개 다운로드 URL 생성, `1.2.3.4:5678`처럼 포트가 붙은 IP rate limit 유지). 직접 클라이언트 접근이 차단된 경우에만 켜세요. |

**Docker 실행:**

```bash
docker run -d \
  -e HOST=0.0.0.0 \
  -e MCP_ALLOWED_HOSTS="<your-host>:3333" \
  -e STREAMABLE_HTTP=true \
  -e REMOTE_AUTHORIZATION=true \
  -e GITLAB_API_URL="https://gitlab.com/api/v4" \
  -e GITLAB_PERMISSION_MODE=readonly \
  -e SESSION_TIMEOUT_SECONDS=3600 \
  -p 3333:3002 \
  zereight050/gitlab-mcp
```

클라이언트가 사용하는 호스트와 포트를 `MCP_ALLOWED_HOSTS`(또는 `MCP_SERVER_URL`)에 지정하지 않으면 원격 `/mcp` 요청이 `403 Host header is not allowed`로 실패합니다.

**클라이언트 설정 예시 (Cursor):**

```json
{
  "mcpServers": {
    "GitLab": {
      "url": "http(s)://<your_mcp_gitlab_server>/mcp",
      "headers": {
        "Authorization": "Bearer glpat-..."
      }
    }
  }
}
```

또는 `Private-Token: glpat-xxxxxxxxxxxxxxxxxxxx` / `Authorization: Bearer glpat-xxxxxxxxxxxxxxxxxxxx` 헤더를 전송합니다.

> **주의:** `REMOTE_AUTHORIZATION`은 SSE 전송과 **호환되지 않습니다.** `STREAMABLE_HTTP=true`가 필수입니다.

**참고:**
- 세션(`mcp-session-id`)은 GitLab 사용자별로 격리됩니다. 다른 사용자의 토큰으로 요청하면 `404 Session not found`, 토큰 없는 `GET`/`DELETE /mcp`는 `401`을 반환합니다.
- **타임아웃 및 한도:** 비활성 세션은 `SESSION_TIMEOUT_SECONDS`(기본 1시간) 후 닫히며 다음 요청은 `404`를 받아 재초기화됩니다. `/mcp` 요청은 `MAX_REQUESTS_PER_MINUTE`(기본 60, 프로세스당 60초 고정 윈도우)로 IP별·세션별 제한되며(stateless 모드는 세션별 제외), 최대 동시 세션 수는 `MAX_SESSIONS`(기본 1000)입니다.

</details>

<details>
<summary><strong>Docker 전송 예제 및 세션 한도</strong> (Streamable HTTP 및 구버전 SSE)</summary>

**Streamable HTTP (권장):**

```bash
docker run -i --rm \
  -e HOST=0.0.0.0 \
  -e REMOTE_AUTHORIZATION=true \
  -e GITLAB_API_URL="https://gitlab.com/api/v4" \
  -e GITLAB_PERMISSION_MODE=readonly \
  -e GITLAB_TOOLSETS=core,wiki,milestones,pipelines \
  -e STREAMABLE_HTTP=true \
  -p 3333:3002 \
  zereight050/gitlab-mcp
```

```json
{
  "mcpServers": {
    "gitlab": {
      "type": "streamable-http",
      "url": "http://localhost:3333/mcp",
      "headers": {
        "Authorization": "Bearer glpat-..."
      }
    }
  }
}
```

**Streamable HTTP 유휴 타임아웃:** `REMOTE_AUTHORIZATION`이나 `GITLAB_MCP_OAUTH`가 없는 서버 측 토큰 모드를 포함해 모든 Streamable HTTP 모드에 `SESSION_TIMEOUT_SECONDS`(기본 1시간)가 적용됩니다. 열려 있는 `GET /mcp` 스트림은 스트림이 닫히거나(닫힐 때 타이머 재시작) 다음 `POST /mcp`가 올 때까지 유휴 타이머를 일시 정지하며, 만료되면 세션이 닫히고 다음 요청은 `404`를 받아 재초기화됩니다.

> **주의:** **SSE는 더 이상 권장되지 않으며(deprecated)** v4.0.0에서 제거됩니다. `STREAMABLE_HTTP=true`와 `STREAMABLE_HTTP_AUTH_TOKEN`을 사용하고 클라이언트를 `/mcp`로 전환하세요. 전환 절차는 [`SSE`](./docs/configuration/environment-variables.md#sse)를 참고하세요.

**레거시 SSE 예제** (변수 이름만 넘기면 Docker가 export된 `GITLAB_PERSONAL_ACCESS_TOKEN` 값을 컨테이너로 복사합니다):

```bash
docker run -i --rm \
  -e HOST=0.0.0.0 \
  -e GITLAB_PERSONAL_ACCESS_TOKEN \
  -e GITLAB_API_URL="https://gitlab.com/api/v4" \
  -e GITLAB_PERMISSION_MODE=readonly \
  -e GITLAB_TOOLSETS=core,wiki,milestones,pipelines \
  -e SSE=true \
  -e SSE_AUTH_TOKEN=your_mcp_sse_token \
  -p 3333:3002 \
  zereight050/gitlab-mcp
```

```json
{
  "mcpServers": {
    "gitlab": {
      "type": "sse",
      "url": "http://localhost:3333/sse",
      "headers": {
        "Authorization": "Bearer your_mcp_sse_token"
      }
    }
  }
}
```

**SSE 세션 한도:** `GET /sse`는 `MAX_SESSIONS`(기본 1000, 초과 시 `503` 및 `/health`가 `503` `status: "degraded"` 반환), IP당 `MAX_REQUESTS_PER_MINUTE`(기본 60, 초과 시 `429`), `SESSION_TIMEOUT_SECONDS` 유휴 타임아웃(`POST /messages` 없이 SSE 스트림만 열어두는 것은 활동으로 인정되지 않음)을 적용합니다.

</details>

## Skill + CLI

**Skill + CLI는 폴백이 아니라 MCP와 동등한 경로입니다.** 같은 `zereight-mcp-gitlab` 바이너리가 `gh` 스타일 GitLab CLI(`tool <name>`, `mr list`, `setup --cursor` / `setup --claude`, `doctor`)로 동작하며, MCP 등록 없이 압축되지 않은 전체 출력을 터미널에서 바로 얻습니다. 사전 작성된 에이전트 스킬은 [`skills/gitlab-mcp/`](./skills/gitlab-mcp/)([`SKILL.md`](./skills/gitlab-mcp/SKILL.md) ~800 토큰 + [`reference/`](./skills/gitlab-mcp/reference/) 워크플로우)에 포함되어 있습니다.

```bash
npx skills add zereight/gitlab-mcp --skill gitlab-mcp-skill
zereight-mcp-gitlab user whoami
zereight-mcp-gitlab mr list
```

| MCP를 쓸 때 | CLI를 쓸 때 |
| --- | --- |
| 채팅에서 구조화된 도구가 필요할 때 | 전체 페이로드(diff, 로그, 아티팩트)가 필요할 때 |
| `jmespath`나 compact 결과로 충분할 때 | `GITLAB_MCP_COMPACT_RESULTS`가 켜져 있고 나머지는 터미널에서 볼 때 |
| 이미 MCP 서버를 등록했을 때 | PAT가 있거나 `auth`를 했고 MCP가 필요 없을 때 |

Human CLI는 절대 compact되지 않으며 동일한 권한 모드, 툴셋, 정규식 및 정책 필터를 따릅니다. 파괴적 도구와 `GITLAB_TOOL_POLICY_APPROVE` 도구는 `--yes`가 필요합니다. `GITLAB_MCP_COMPACT_RESULTS=true`로 큰 MCP 응답을 축약할 때는 셸 안전 값이 보장될 때 `cli` 명령을, 그렇지 않으면 셸 없이 실행할 `cli_argv` 배열을 함께 반환합니다. 자세한 내용은 [MCP 없이 CLI](./docs/getting-started/cli-without-mcp.md)와 [Human CLI](./docs/getting-started/cli-arguments.md#human-cli)를 참고하세요.

<details>
<summary><strong>Cursor rule / <code>CLAUDE.md</code> 스니펫</strong></summary>

```
GitLab 머지 리퀘스트, 이슈, 파이프라인은 이 MCP(@zereight/mcp-gitlab)로 처리하세요.
기본 core 도구로 시작하고, 확장은 discover_tools를 호출하세요. GITLAB_TOOLSETS=all은 쓰지 마세요.
list_merge_request_changed_files 다음 배치 get_merge_request_file_diff를 우선하세요.
결과는 jmespath 또는 compact를 쓰고, 전체 diff와 job 로그는 CLI를 쓰세요.
```

</details>

## 설정

대부분의 배포는 아래 시작 조합 중 하나만 필요합니다(전체 목록은 [환경 변수 레퍼런스](./docs/configuration/environment-variables.md) 참고):

- **로컬 PAT:** `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_API_URL`
- **로컬 OAuth:** `GITLAB_USE_OAUTH=true`, `GITLAB_OAUTH_CLIENT_ID`, `GITLAB_OAUTH_REDIRECT_URI`, `GITLAB_API_URL`
- **원격 멀티유저 HTTP:** `STREAMABLE_HTTP=true`, `REMOTE_AUTHORIZATION=true` (또는 `GITLAB_MCP_OAUTH=true`), `MCP_TRUST_PROXY=true` (리버스 프록시 뒤), `MAX_REQUESTS_PER_MINUTE=300`, `MCP_SERVER_URL` 또는 `MCP_ALLOWED_HOSTS`, `HOST`, `PORT`
- **다중 병렬 배포:** 인스턴스마다 고유한 `MCP_SERVER_NAME` 지정(예: `gitlab-selfhosted-readonly`)
- **멀티 파드 HPA (stateless):** 위 설정 + `OAUTH_STATELESS_MODE=true`, `OAUTH_STATELESS_SECRET` ([Stateless 모드](./docs/configuration/stateless-mode.md))

### 권한 및 도구 필터링

`GITLAB_PERMISSION_MODE=modify`는 생성·수정을 허용하되 모든 삭제 도구와 파괴적 중단 도구(`cancel_pipeline`, `cancel_pipeline_job`, `stop_environment`, `stop_stale_environments`, `unprotect_branch`, `unprotect_tag`) — `execute_graphql` 파괴적 mutation과 `push_files`의 `delete`/`move` 액션 포함 — 를 차단합니다. 읽기 전용은 `GITLAB_PERMISSION_MODE=readonly`를 쓰세요. `modify`는 `gitlab_api_request`를 부분적으로만 제한합니다(`DELETE`는 거부하지만 중단 엔드포인트를 포함한 `POST`/`PUT`/`PATCH`는 허용). `GITLAB_TOOLSETS=<group,…>`(명시 목록은 기본 `core`를 대체하므로 `wiki`/`milestones`/`pipelines` 추가 시 기존 목록에 이어붙이기), `GITLAB_TOOLS=<tool,…>`, `GITLAB_DENIED_TOOLS_REGEX`와 조합할 수 있습니다. [Feature Toggles](./docs/tools/index.md#feature-toggles) 참고.

> [!CAUTION]
> `gitlab_api_request`(`api` 툴셋)는 프로젝트 허용 목록, 도구 수준 제한(`GITLAB_TOOLS`, 다른 도구의 `GITLAB_DENIED_TOOLS_REGEX`), 개별 도구 안전 검사를 우회합니다. `GITLAB_MCP_OAUTH=true`일 때 `GITLAB_OAUTH_ALLOWED_GROUPS` 멤버십 검사는 여전히 서버 접속 허용 여부를 결정하지만, 접속한 사용자는 해당 그룹 밖의 리소스도 요청할 수 있습니다. 토큰의 전체 권한 범위가 노출되며 프롬프트 인젝션으로 호출될 수 있으므로 이러한 제한에 의존하는 운영자는 절대 활성화하지 마세요.
> `GITLAB_TOOLSETS`에 `api`를 명시해야만 켜집니다(`GITLAB_TOOLSETS=all`, `discover_tools`, `GITLAB_TOOLS`, `GITLAB_TOOL_PROFILE`로는 켜지지 않음). `GITLAB_ALLOWED_PROJECT_IDS`나 세션 프로젝트 범위가 있으면 허용된 프로젝트의 `/projects/:id` 경로만 수락하고 `/search`, `/users`, `/groups/:id`, `/runners` 등은 거부하지만, 본문·쿼리 파라미터 안의 다른 프로젝트 지정은 검사하지 않습니다. `GITLAB_PROJECT_ID`와 OAuth 그룹 허용 목록도 이 도구에는 적용되지 않습니다.

<details>
<summary><strong>자주 참조하는 변수 및 v3.0.0 제거 설정 마이그레이션</strong></summary>

**자주 참조하는 변수:** `GITLAB_API_URL`, `GITLAB_PERSONAL_ACCESS_TOKEN`, `GITLAB_USE_OAUTH`, `REMOTE_AUTHORIZATION`, `MCP_TRUST_PROXY`, `MAX_REQUESTS_PER_MINUTE`, `MAX_SESSIONS`, `MCP_ALLOWED_HOSTS`, `MCP_ALLOWED_ORIGINS`, `GITLAB_MCP_OAUTH`, `GITLAB_OAUTH_CALLBACK_PROXY`, `GITLAB_OAUTH_ALLOWED_REDIRECT_URIS`, `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`, `OAUTH_DISABLE_REFRESH_TOKEN`, `OAUTH_STATELESS_MODE`, `OAUTH_STATELESS_SECRET`, `GITLAB_AUDIT_LOG` (옵트인 SIEM NDJSON 감사 로그).

> **주의 — v3.0.0 호환성 변경 (`GITLAB_API_URL` 다중 목록):** `GITLAB_API_URL`(및 `--api-url`)은 쉼표로 구분된 여러 URL을 받을 수 있습니다(예: `https://a.example/api/v4,https://b.example/api/v4`). 사용자 이름이나 비밀번호 안의 쉼표는 `%2C`로 적어야 합니다(`https://alice:p%2Cw@host`). v3.0.0부터 자격 증명 내부에 있을 가능성이 있는 쉼표(`https://alice:123,https:word@host`)는 추측 분할 대신 시작 오류로 중단됩니다. `%2C`로 인코딩하거나 사용되지 않는 자격 증명을 제거하세요. [`GITLAB_API_URL`](./docs/configuration/environment-variables.md#gitlab_api_url) 참고.

**v3.0.0에서 제거된 설정:** 활성화된 구 설정은 접근 제한을 조용히 해제하는 대신 마이그레이션 오류로 서버 시작을 중단합니다. 비어 있거나 false인 구 설정도 구성에서 삭제하세요.

| 제거된 환경 변수 / CLI 플래그 | 대체 설정 |
| --- | --- |
| `GITLAB_READ_ONLY_MODE` / `--read-only` | `GITLAB_PERMISSION_MODE=readonly` / `--permission-mode=readonly` |
| `GITLAB_ALLOWED_GROUPS` / `--allowed-groups` | `GITLAB_OAUTH_ALLOWED_GROUPS` / `--oauth-allowed-groups` (`GITLAB_MCP_OAUTH=true`일 때만 검사; [원격 HTTP](#원격-http-및-셀프호스트) 참고) |
| `USE_GITLAB_WIKI` / `--use-wiki` | `GITLAB_TOOLSETS` / `--toolsets`에 `wiki` 추가 (미설정 시 `core,wiki`) |
| `USE_MILESTONE` / `--use-milestone` | `GITLAB_TOOLSETS` / `--toolsets`에 `milestones` 추가 (미설정 시 `core,milestones`) |
| `USE_PIPELINE` / `--use-pipeline` | `GITLAB_TOOLSETS` / `--toolsets`에 `pipelines` 추가 (미설정 시 `core,pipelines`), CI lint 사용 시 `GITLAB_TOOLS=validate_ci_lint,validate_project_ci_lint` / `--tools=validate_ci_lint,validate_project_ci_lint` 추가 |

켜져 있던 설정만 대체하고 기존 툴셋은 그대로 유지하세요. `GITLAB_TOOLSETS`(또는 우선 적용되는 `--toolsets`)가 미설정이나 유효 이름이 없었다면 `core`에 켜져 있던 툴셋을 더해 쓰고(`core,wiki`, `core,pipelines`), 이미 목록이 있었다면 `core`를 임의로 추가하지 말고 뒤에 이어붙이세요(`GITLAB_TOOLSETS=search` → `search,wiki`). 기존 `GITLAB_TOOLS`는 덮어쓰지 말고 추가하고, 기존 `GITLAB_TOOLSETS=all`은 유지하세요. `GITLAB_TOOL_PROFILE=slim`과 `USE_*`를 `GITLAB_TOOLSETS` 없이 썼다면 명시 목록이 slim을 꺼 `list_labels`가 추가되므로, `GITLAB_TOOLS`에 `list_labels`가 없는 한 `GITLAB_DENIED_TOOLS_REGEX=^list_labels$`(기존 패턴이 있으면 `^delete_.*|^list_labels$`로 병합)를 함께 설정하세요.

자세한 내용은 [v2 → v3 마이그레이션 가이드](./docs/migration/v2-to-v3.md)를 참고하세요.

</details>

## 도구

머지 리퀘스트, 이슈, 파이프라인, 잡, CI/CD 실패 포렌식(`forensics` 옵트인 툴셋), 배포, 환경, 아티팩트, 마일스톤, 위키, 저장소, 브랜치, 릴리스, 태그, 라벨, 사용자, 이벤트, work item, 웹훅, 코드 검색, CI/CD 변수, dependency proxy, 취약점, 러너, 스니펫, GraphQL 실행에 걸쳐 **297개 도구**를 제공합니다. 기본으로는 **40개 도구**만 노출하고, 추가 툴셋 카테고리는 `discover_tools`로 필요할 때 활성화합니다(명시 전용 `api` — 위 주의 사항 참고 — 및 별도 `execute_graphql` 제외).

- 읽기/쓰기 표시가 포함된 자동 생성 전체 카탈로그는 **[Tools Reference](./docs/tools/index.md)**에서 확인하세요.
- **팁 (`project_id`):** 숫자 ID 또는 URL 인코딩된 경로를 전달하세요(예: `project_id=group%2Fproject`, 중첩 그룹은 `group%2Fsubgroup%2Fproject`, MR은 `merge_request_iid=123`).

<details>
<summary><strong>Wiki 페이지 제목과 slug</strong> (업데이트 시 링크 깨짐 방지)</summary>

GitLab은 wiki 페이지 제목에서 **slug**(URL, `/-/wikis/<slug>`)를 도출합니다. 따라서 `update_wiki_page` / `update_group_wiki_page`에 `title`을 전달하면 **페이지 이름이 바뀌고 URL이 변경**(중첩 페이지는 경로 이동까지 발생)되어 기존 링크가 깨집니다.

URL을 유지한 채 **표시 제목**만 변경하려면 `title`을 생략하고 페이지 내용의 YAML front matter에 제목을 적어 업데이트하세요:

```markdown
---
title: 사용자 지정 표시 제목
---

페이지 본문…
```

다시 읽을 때 `get_wiki_page`에 `render_html: true`를 전달하면 `front_matter` 필드가 채워집니다(일반 `title` 필드는 항상 slug 기준 값을 반환합니다).

</details>

## FAQ

**어떻게 인증하나요?** 로컬 데스크톱은 `GITLAB_PERSONAL_ACCESS_TOKEN`(또는 `GITLAB_PERSONAL_ACCESS_TOKEN_FILE`)이 가장 간단합니다. 로컬 OAuth는 `GITLAB_USE_OAUTH=true`(또는 디바이스 플로우 `zereight-mcp-gitlab auth`), 원격 Claude.ai는 `GITLAB_MCP_OAUTH=true`, 멀티유저 HTTP는 `REMOTE_AUTHORIZATION=true`와 요청별 토큰 헤더를 사용합니다.

**왜 도구가 ~40개만 보이나요?** 기본 `core` 툴셋 38개와 상시 활성화 `discover_tools`·`help`만 먼저 노출해 세션 시작 스키마 비용을 ~11k 토큰으로 유지하기 때문입니다. `discover_tools`를 인자 없이 호출해 카테고리를 확인한 뒤 필요한 카테고리(`pipelines`, `wiki`, …)를 세션에 활성화하세요(`OAUTH_STATELESS_MODE=true`에서는 `GITLAB_TOOLSETS`로 고정). **`GITLAB_TOOLSETS=all`은 쓰지 마세요** — ~66k 토큰을 소비하며 그래도 `api`는 켜지지 않습니다.

**로컬 OAuth vs MCP OAuth vs 원격 인증 차이는?** 로컬 OAuth는 서버와 같은 머신에서 브라우저를 엽니다. MCP OAuth는 공개 HTTPS 서버와 Claude.ai 같은 원격 OAuth 클라이언트용입니다. 원격 인증은 OAuth 과정 없이 호출자의 PAT나 job token을 헤더로 전달합니다.

**응답이 너무 클 때는?** 모든 도구 호출에 `jmespath`를 넘기거나, `GITLAB_MCP_COMPACT_RESULTS=true`로 큰 응답을 미리보기 + CLI 명령으로 축약하세요. 추천 옵트인 설정(둘 다 기본 꺼짐): `GITLAB_MCP_LIST_SUMMARY_DEFAULT=true`(`--list-summary-default=true`)는 지원 목록 도구에 `summary: false`가 없을 때 요약본을 반환하며, `GITLAB_MCP_COMPACT_TOOLS`(`--compact-tools`)는 `get_pipeline_job_output` 등 지정 도구만 축약합니다([Compact MCP Results](./docs/configuration/environment-variables.md#compact-mcp-results)).

**왜 `api` 툴셋이 위험한가요?** `gitlab_api_request`는 그룹/프로젝트 허용 목록, 다른 도구 필터, 개별 도구 안전 검사를 우회하며 프롬프트 인젝션으로 악용될 수 있습니다. `GITLAB_TOOLSETS`에 `api`를 직접 넣어야만 활성화됩니다(`all`, `discover_tools`, `GITLAB_TOOLS`로는 켜지지 않음).

## 기여 및 테스트

기여를 환영합니다 — 개발 환경 설정, 코딩 규칙, PR 가이드는 [CONTRIBUTING.md](./CONTRIBUTING.md)를 참고하세요.

```bash
npm run test:mock         # 빠른 단위 + mock 서버 테스트 (GitLab 자격 증명 불필요)
npm run test:remote-auth  # 원격 인증 mock 테스트
npm run test:all          # mock + live API 테스트 (live 테스트는 GitLab 토큰 필요)
npm run test:live         # 샌드박스 프로젝트 대상 live API 검증
```

### 기여자

<a href="https://github.com/zereight/gitlab-mcp/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zereight/gitlab-mcp&amp;max=200" alt="gitlab-mcp 기여자">
</a>

## Claude로 유지보수합니다

기여자와 메인테이너가 Claude로 이 프로젝트를 만들고, 그 결과가 실제로 배포됐습니다. 디버그 로그에 토큰이 남지 않게 한 수정, OAuth CSRF·XSS 수정, 세션별 프로젝트 허용 목록, `update_file_patch` 도구 등이 있습니다. 메인테이너는 PR 리뷰에도 Claude를 쓰며, 무엇을 머지하고 릴리스할지는 메인테이너가 결정합니다.

- [Built with Claude](./docs/reference/built-with-claude.md)(영문)에서 배포된 변경과 해당 PR, 릴리스를 볼 수 있습니다.
- Claude와 함께 작성한 커밋에는 Claude가 공동 작성자로 표시됩니다: [해당 커밋 보기](https://github.com/search?q=repo%3Azereight%2Fgitlab-mcp+%22Co-authored-by%3A+Claude%22&type=commits)
- [`CLAUDE.md`](./CLAUDE.md)에는 Claude Code가 따를 빌드·테스트·보안 규칙이 있습니다.
- 기여자도 같은 방식으로 리뷰할 수 있습니다. Claude Code에서 이 저장소를 열고 [`/review-pr <번호>`](./.claude/skills/review-pr/SKILL.md)를 실행하세요.

이 프로젝트는 독립 프로젝트이며, Anthropic과 제휴하거나 Anthropic의 보증을 받지 않았습니다.

## 후원

[GitHub Sponsors](https://github.com/sponsors/zereight) 후원금은 GitLab E2E 테스트 비용에 쓰입니다. 무료 테스트 인스턴스로는 확인할 수 없는 Premium/Ultimate 기능(milestone burndown 차트, iteration 등)을 테스트하기 위한 유료 GitLab 플랜과 live API 테스트 인프라 비용입니다.

## 라이선스

MIT — [LICENSE](./LICENSE)를 참고하세요.

## Star History

[![Star History Chart](./assets/star-history.png)](https://www.star-history.com/?repos=zereight%2Fgitlab-mcp&type=date&legend=top-left)
