# Five Pillars Roadmap — Architecture & Security RFC (v3.6 – v4.0)

**Date:** 2026-12-29  
**Status:** Accepted (Phase 0 & Phase 1 ready for tracking issues)  
**Baseline:** `origin/main` `v3.5.4` (`25d23c00`)  
**Scope:** Five opt-in capability pillars beyond raw GitLab API wrapping — (1) CI/CD failure forensics, (2) cross-repo impact & decision indexing, (3) Admin/SRE/FinOps audits, (4) air-gapped single-binary / local-LLM / human-in-the-loop approval, and (5) Free/CE-compatible AppSec MR risk gates.

---

## Overview

`@zereight/mcp-gitlab` already covers broad GitLab REST and GraphQL operations (294 tools), lean startup profiles, JMESPath filtering, response masking, SIEM audit logging, and stateless multi-pod OAuth. The remaining high-value gaps are no longer additional CRUD endpoints; they require server-side preprocessing, operator-focused auditing, local cross-repo indexing, Free/CE security analysis, and zero-dependency air-gapped deployment.

This RFC specifies the schemas, security boundaries, token/package budgets, and release milestones to ship all five pillars incrementally without bloating the default `core` experience or breaking stateless deployments.

---

## Baseline Constraints (`v3.5.4`)

Every milestone must preserve the verified constraints enforced in CI:

| Constraint                   | Baseline (`v3.5.4` / fixtures)                                                                                          | Enforcement strategy in this RFC                                                                                                                                   |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Default `tools/list` budget  | `40` tools / `48,809 B` / `10,588` tokens (ceiling `11,900`)                                                            | All new toolsets use `isDefault: false`; `default`, `slim`, and `readonly` budgets stay unchanged                                                                  |
| `GITLAB_TOOLSETS=all` budget | `291` tools / `303,566 B` / `65,561` tokens (ceiling `300` tools / `72,700` tokens)                                     | `forensics` (+3) and `appsec` (+3) reach `297` tools (within `300`); `admin` and `impact` use `explicitOnly: true` so they stay outside `all` and `discover_tools` |
| npm package size budget      | Packed `463,366 B` (limit `535,000 B`, ~`71 KB` headroom); unpacked `2,031,571 B` (limit `2,350,000 B`)                 | Pure TypeScript modules only; offline vulnerability DBs and standalone binaries ship outside npm                                                                   |
| Runtime dependencies         | Zero native addons (`re2js`, `jmespath`, `undici`, `zod`, `@modelcontextprotocol/server` `^2.5.0`)                      | No native bindings (e.g., `better-sqlite3`); use `re2js`, `undici`, and Node built-ins                                                                             |
| Approval gate                | `GITLAB_TOOL_POLICY_APPROVE` uses `_confirmed: true` in MCP (`tools/call-tool.ts`) and `--yes` in CLI (`cli/router.ts`) | Introduce `GITLAB_APPROVAL_MODE` with MCP SDK v2 elicitation and signed webhook approval while keeping `self-confirm` as the v3 default                            |
| TLS & proxy                  | `GITLAB_CA_CERT_PATH`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` via `GitLabClientPool`                                   | Extend `GitLabClientPool` with mTLS client certificate options                                                                                                     |
| Governance                   | New tools, auth, defaults, and CI workflows require an `approved` issue first ([Contributing](../contributing.md))      | Open dedicated `approved` tracking issues per phase; synchronize `README*.md` (4 locales), `docs/tools/`, `skills/`, and `changelog.d/`                            |

---

## Locked Architectural Decisions

1. **In-repo integration first, re-evaluate at Phase 3 → 4:** Phases 0–5 live inside `@zereight/mcp-gitlab` as opt-in toolsets plus separate GitHub Release binary artifacts. After Phase 3 (`v3.8.0`), compare the measured `npm pack` size against `scripts/check-package-size.ts` to decide whether to raise the pack ceiling or extract Phase 4 (`impact` / `index` CLI) into a companion package.
2. **TypeScript single-binary spike first (Phase 5):** Before building a separate Go core (~15–25 MB), run a 1-week spike comparing Node.js SEA vs. Bun `build --compile` (~70–120 MB) so all 294+ tools stay on one codebase. Revisit a Go core only if air-gapped users prove binary size is a hard blocker.
3. **Read-only / dry-run first for Admin cleanup (Phase 3):** `v3.8.0` ships strictly read-only audit tools plus `plan_cleanup_actions` (returning a deterministic SHA-256 `plan_hash`). Destructive execution (`execute_cleanup_plan`) ships separately in `v3.8.1+` after Phase 0 human-in-the-loop approval is field-proven, and unconditionally requires `GITLAB_APPROVAL_MODE=elicitation` or `webhook` (refusing `self-confirm`, even when `GITLAB_TOOL_POLICY_APPROVE` is unset).
4. **Offline-by-default dependency scanning (Phase 2):** `scan_mr_dependencies` defaults to `source: "offline"` (`GITLAB_OSV_DB_PATH` / local `GITLAB_TRIVY_BIN`) so private package names are never sent to external endpoints by default. Online `api.osv.dev` queries require explicit opt-in (`GITLAB_APPSEC_ALLOW_ONLINE_OSV=true`) and are unconditionally blocked under `GITLAB_AIRGAPPED=true`.

---

## Inventory of Proposed Additions

### New Toolsets & Tools

| Target    | Toolset ID  | `isDefault` | `explicitOnly` | Tool name                   | Policy set (`tools/tool-policy.ts`) | Purpose                                                                                                                                                               |
| --------- | ----------- | ----------- | -------------- | --------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `v3.6.0`  | `forensics` | `false`     | `false`        | `summarize_job_failure`     | `readOnlyTools`                     | Strip ANSI/sections and extract bounded failure root cause                                                                                                            |
| `v3.6.0`  | `forensics` | `false`     | `false`        | `diagnose_failed_pipeline`  | `readOnlyTools`                     | Aggregate failed jobs + diff against last green pipeline                                                                                                              |
| `v3.6.0`  | `forensics` | `false`     | `false`        | `get_flaky_tests`           | `readOnlyTools`                     | Classify `new_regression`, `known_flaky`, and `infra_error`                                                                                                           |
| `v3.7.0`  | `appsec`    | `false`     | `false`        | `audit_ci_config`           | `readOnlyTools`                     | Static security audit of `.gitlab-ci.yml` and local/project includes                                                                                                  |
| `v3.7.0`  | `appsec`    | `false`     | `false`        | `assess_mr_risk`            | `readOnlyTools`                     | Score MR risk across sensitive paths, CI/auth edits, and `re2js` secret checks                                                                                        |
| `v3.7.0`  | `appsec`    | `false`     | `false`        | `scan_mr_dependencies`      | `readOnlyTools`                     | Audit newly added/bumped lockfile dependencies against offline/opt-in CVE sources                                                                                     |
| `v3.8.0`  | `admin`     | `false`     | `true`         | `audit_storage_usage`       | `readOnlyTools`                     | Top storage consumers across repos, artifacts, packages, and registries                                                                                               |
| `v3.8.0`  | `admin`     | `false`     | `true`         | `audit_runner_health`       | `readOnlyTools`                     | Offline, stale, outdated, or queue-starved runners                                                                                                                    |
| `v3.8.0`  | `admin`     | `false`     | `true`         | `audit_tokens_and_access`   | `readOnlyTools`                     | Expiring, dormant, or over-privileged tokens and accounts                                                                                                             |
| `v3.8.0`  | `admin`     | `false`     | `true`         | `audit_seat_utilization`    | `readOnlyTools`                     | Inactive billable seats for license FinOps                                                                                                                            |
| `v3.8.0`  | `admin`     | `false`     | `true`         | `plan_cleanup_actions`      | `readOnlyTools`                     | Deterministic dry-run cleanup plan with SHA-256 `plan_hash`                                                                                                           |
| `v3.8.1+` | `admin`     | `false`     | `true`         | `execute_cleanup_plan`      | `destructiveTools`, `deleteTools`   | Execute a hashed cleanup plan; requires `GITLAB_APPROVAL_MODE=elicitation` or `webhook` even when `GITLAB_TOOL_POLICY_APPROVE` is unset (never allows `self-confirm`) |
| `v3.9.0`  | `impact`    | `false`     | `true`         | `analyze_cross_repo_impact` | `readOnlyTools`                     | Query downstream CI includes/triggers and package dependents from local index                                                                                         |
| `v3.9.0`  | `impact`    | `false`     | `true`         | `search_org_decisions`      | `readOnlyTools`                     | Search indexed merged MR rationales and resolved review decisions                                                                                                     |
| `v3.9.0`  | `impact`    | `false`     | `true`         | `get_index_status`          | `readOnlyTools`                     | Report index freshness, coverage scope, and skipped/failed projects                                                                                                   |

### New Environment Variables & CLI Flags

| Environment variable             | CLI flag                         | Default        | Phase | Summary                                                                                                                                                                                                            |
| -------------------------------- | -------------------------------- | -------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GITLAB_TOOL_PROFILE=micro`      | `--tool-profile=micro`           | `full`         | 0     | 12-tool ultra-lean profile with compacted schema descriptions (measured `2,888` `cl100k_base` tokens, ceiling `3,200`, `-73.3%` vs. default) for 8k–32k local LLMs                                                 |
| `GITLAB_APPROVAL_MODE`           | `--approval-mode`                | `self-confirm` | 0     | `self-confirm` \| `elicitation` \| `webhook`                                                                                                                                                                       |
| `GITLAB_APPROVAL_WEBHOOK_URL`    | `--approval-webhook-url`         | unset          | 0     | HTTPS endpoint for `webhook` approval requests (loopback allowed for tests)                                                                                                                                        |
| `GITLAB_APPROVAL_WEBHOOK_SECRET` | `--approval-webhook-secret`      | unset          | 0     | HMAC-SHA256 signing key (`*_FILE` supported)                                                                                                                                                                       |
| `GITLAB_APPROVAL_TIMEOUT_MS`     | `--approval-timeout-ms`          | `120000`       | 0     | Approval wait timeout in ms (`5000`–`600000`)                                                                                                                                                                      |
| `GITLAB_CLIENT_CERT_PATH`        | `--client-cert-path`             | unset          | 0     | mTLS client certificate PEM path                                                                                                                                                                                   |
| `GITLAB_CLIENT_KEY_PATH`         | `--client-key-path`              | unset          | 0     | mTLS client private key PEM path                                                                                                                                                                                   |
| `GITLAB_CLIENT_KEY_PASSPHRASE`   | `--client-key-passphrase`        | unset          | 0     | Optional passphrase for encrypted mTLS private key (`*_FILE` supported)                                                                                                                                            |
| `GITLAB_MCP_STATE_DIR`           | `--state-dir`                    | unset          | 0     | Opt-in local state/index directory (disabled in `OAUTH_STATELESS_MODE=true`; always runs built-in secret scrubbing before disk writes even when `GITLAB_MASKING_ENABLED=false`, plus `MaskingEngine` when enabled) |
| `GITLAB_OSV_DB_PATH`             | `--osv-db-path`                  | unset          | 2     | Local offline OSV vulnerability database directory/file                                                                                                                                                            |
| `GITLAB_TRIVY_BIN`               | `--trivy-bin`                    | unset          | 2     | Optional local `trivy` binary path for offline dependency scans                                                                                                                                                    |
| `GITLAB_APPSEC_ALLOW_ONLINE_OSV` | `--appsec-allow-online-osv=true` | `false`        | 2     | Explicit opt-in for `https://api.osv.dev/v1/querybatch` queries                                                                                                                                                    |
| `GITLAB_AIRGAPPED`               | `--airgapped=true`               | `false`        | 5     | Strict air-gap switch: blocks non-GitLab outbound network calls except to the explicitly configured approval webhook host (which may be external)                                                                  |

New CLI subcommands:

- `zereight-mcp-gitlab index <sync|status|purge>` (Phase 4)
- `zereight-mcp-gitlab doctor --airgap` (Phase 5)

---

## Phase 0: Shared Foundation (`v3.6.0`)

### 1. `GITLAB_TOOL_PROFILE=micro`

- **Files:** `config-tool-profile.ts`, `tools/tool-profile.ts`, `tools/exposure-policy.ts`, `test/tools-list-budget.test.ts`, `test/fixtures/tools-list-token-budget.json`.
- **Included tools (12 total when `GITLAB_TOOLSETS` is unset):** `discover_tools`, `help`, `get_project`, `list_merge_requests`, `get_merge_request`, `list_merge_request_changed_files`, `get_merge_request_file_diff`, `create_merge_request_note`, `list_issues`, `get_issue`, `list_pipelines`, `get_pipeline_job_output`.
- **Budget (measured `2026-12-29`):** `2,888` `cl100k_base` tokens (`13,408 B`, `-73.3%` vs. default `10,816` tokens) via compacted tool/property descriptions (`tools/listed-tools.ts`); enforced ceiling `<= 3,200` tokens (`<= 14,500 B`) in `test/fixtures/tools-list-token-budget.json`. Under `GITLAB_PERMISSION_MODE=readonly`, `create_merge_request_note` is omitted (11 tools).

### 2. Human-in-the-Loop Approval Gate (`tools/approval-gate.ts`)

- **Current gap:** `tools/call-tool.ts` enforces `GITLAB_TOOL_POLICY_APPROVE` by asking the model to re-call with `_confirmed: true`, which a prompt-injected model can satisfy without human involvement.
- **Modes (`GITLAB_APPROVAL_MODE`):**
  - `self-confirm` (default in v3): preserves existing `_confirmed: true` behavior.
  - `elicitation`: invokes MCP SDK v2 `server.elicitInput(...)` displaying the tool name, masked argument summary, and target project/resource. Fails closed when the connected client does not advertise `elicitation` capability, directing operators to CLI `--yes` or `webhook` mode.
  - `webhook`: sends an HMAC-SHA256-signed (`X-GitLab-MCP-Signature`) JSON request `{ request_id, tool_name, masked_args, project_id, actor, expires_at }` to `GITLAB_APPROVAL_WEBHOOK_URL` and requires `{ status: "approved", approver }` within `GITLAB_APPROVAL_TIMEOUT_MS`.
- **Audit trail:** Extend `utils/audit-log.ts` NDJSON records with `approvalMode`, `approvalStatus`, and optional sanitized `approver`.

### 3. mTLS Client Certificates (`gitlab-client-pool.ts`)

- Require `GITLAB_CLIENT_CERT_PATH` and `GITLAB_CLIENT_KEY_PATH` as a pair; fail fast at startup if only one is provided or unreadable.
- Pass `cert`, `key`, and optional `passphrase` into the `undici` TLS connect options alongside existing `GITLAB_CA_CERT_PATH`.
- Add mTLS handshake diagnostics to `utils/health-check-transport-error.ts` while guaranteeing key material and passphrases never appear in logs or error messages.

### 4. Opt-in Local State Layer (`state/store.ts`)

- When `GITLAB_MCP_STATE_DIR` is unset, zero files are created or read.
- When `OAUTH_STATELESS_MODE=true`, stateful features are automatically disabled with a startup warning so multi-pod HPA deployments never diverge across local disks.
- Use atomic-rename versioned JSON/NDJSON files (`0700` directory, `0600` files) with zero native dependencies.
- **Mask-before-write invariant (including when masking is disabled):** `state/store.ts` unconditionally runs a built-in secret scrubber (redacting GitLab tokens such as `glpat-*`, `Bearer` credentials, and PEM private keys) before every disk write — even when `GITLAB_MASKING_ENABLED` is off (`MaskingEngine` is `undefined`). When `GITLAB_MASKING_ENABLED=true`, the active `MaskingEngine` runs first and the built-in scrubber runs as a mandatory second pass before persisting any payload to disk.

---

## Phase 1: Pillar 1 — CI/CD Failure Forensics (`forensics`, `v3.6.0`)

### Input Schemas (`schemas.ts`)

```ts
export const SummarizeJobFailureSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.number().int().positive().describe("Failed GitLab job ID"),
  max_chars: z.number().int().min(400).max(8000).default(1800),
  context_lines: z.number().int().min(0).max(30).default(5),
});

export const DiagnoseFailedPipelineSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_id: z.coerce.number().int().positive().describe("Failed pipeline ID"),
  max_failed_jobs: z.number().int().min(1).max(10).default(5),
  compare_with_last_green: z.boolean().default(true),
  include_flaky_history: z.boolean().default(true),
  max_chars_per_job: z.number().int().min(300).max(3000).default(1000),
});

export const GetFlakyTestsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  ref: z.string().optional(),
  window_pipelines: z.number().int().min(5).max(50).default(20),
  min_flip_count: z.number().int().min(1).max(20).default(2),
});
```

### Design & Guardrails

- **Deterministic log pipeline (`tools/forensics.ts`):** Strip ANSI escape sequences and GitLab `section_start`/`section_end` markers → identify the failing section and last executed `$ ...` command → apply `re2js`-backed extractors (Jest, Vitest, Pytest, Go test, Gradle/Maven, Docker build, OOM/timeout, runner system failure) → deduplicate repeated lines → run built-in secret scrubbing (redacting GitLab tokens, `Bearer` credentials, and PEM keys even when `GITLAB_MASKING_ENABLED=false`, plus `MaskingEngine` when enabled) before truncation → truncate to `max_chars` with `original_log_bytes` and `compression_ratio`.
- **Last-green baseline diff:** Query the most recent `success` pipeline on the same `ref` (falling back to the default branch, explicitly tagged in `baseline_source`), then report commit count, changed file paths (capped at 50), runner changes, and **pipeline variable key-name diffs only** (variable values are never fetched or emitted).
- **Resource bounds:** Cap per-job trace download at `10 MB` (tail-stream last `2 MB` when larger) and bound concurrent job fetches.

---

## Phase 2: Pillar 5 — Free/CE AppSec & MR Risk Gate (`appsec`, `v3.7.0`)

Designed specifically to complement `vulnerabilities` (GitLab Ultimate API) with 100% Free/CE compatibility.

### Input Schemas (`schemas.ts`)

```ts
export const AuditCiConfigSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  ref: z.string().optional(),
  file_path: z.string().default(".gitlab-ci.yml"),
  resolve_local_includes: z.boolean().default(true),
  max_include_depth: z.number().int().min(0).max(5).default(3),
});

export const AssessMrRiskSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  merge_request_iid: z.coerce.number().int().positive(),
  max_files: z.number().int().min(1).max(200).default(100),
  sensitive_path_globs: z.array(z.string()).max(30).optional(),
});

export const ScanMrDependenciesSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  merge_request_iid: z.coerce.number().int().positive(),
  source: z.enum(["offline", "trivy", "osv", "auto"]).default("offline"),
  only_added_or_bumped: z.boolean().default(true),
});
```

### Design & Guardrails

- **`audit_ci_config` rules (v1):** Unpinned `:latest` images (`CI001`), `allow_failure: true` on security/test jobs (`CI002`), `privileged: true` / disabled Docker TLS (`CI003`), `curl|sh` remote pipes (`CI004`), secret variable echoing or artifact capture (`CI005`), unprotected deployment rules (`CI006`), unpinned `include: remote:` (`CI007`), missing `artifacts.expire_in` (`CI008`), unverified binary downloads (`CI009`), and unsafe variable override patterns (`CI010`).
- **SSRF & cycle protection:** `include: remote:` URLs are never fetched by the server (reported as `CI007` only). `include: project:` resolves only on the same GitLab instance within `GITLAB_ALLOWED_PROJECT_IDS`, bounded by `max_include_depth <= 5` and a visited-file set.
- **ReDoS & secret safety (`assess_mr_risk`):** All secret and risky-code rules compile exclusively via `re2js`. Findings never echo raw secrets (`{ file, line, rule_id, preview: "glpat-****... (len=26)" }`).
- **Offline-by-default dependency scanning (`scan_mr_dependencies`):** Pure TypeScript parsers for `package-lock.json`, `pnpm-lock.yaml`, `go.sum`, `requirements.txt`, and `Cargo.lock`. Default `source: "offline"` uses `GITLAB_OSV_DB_PATH` (or falls back to `GITLAB_TRIVY_BIN` under `auto`). Online `api.osv.dev` queries require `GITLAB_APPSEC_ALLOW_ONLINE_OSV=true` and are rejected when `GITLAB_AIRGAPPED=true`.

---

## Phase 3: Pillar 3 — Admin / SRE / FinOps Audits (`admin`, `v3.8.0` / `v3.8.1+`)

### Exposure & Scope Controls

- Registered with `explicitOnly: true` (matching `api`): never included in `GITLAB_TOOLSETS=all` or `discover_tools`; requires explicit `GITLAB_TOOLSETS=admin`.
- When `ENABLE_STRICT_PROJECT_SCOPE=true` or `GITLAB_ALLOWED_PROJECT_IDS` is set, `scope: "instance"` calls are rejected.
- HTTP `403` responses return structured remediation hints naming the required admin/owner scope and suggesting `scope: "group"` where applicable.
- **Mandatory human approval for `execute_cleanup_plan` (`v3.8.1+`):** Regardless of whether `GITLAB_TOOL_POLICY_APPROVE` is set, `execute_cleanup_plan` unconditionally requires `GITLAB_APPROVAL_MODE=elicitation` or `webhook` and fails closed under `self-confirm` so a prompt-injected model can never self-approve destructive cleanup.

### Input Schemas (`schemas.ts`)

```ts
export const AuditStorageUsageSchema = z.object({
  scope: z.enum(["group", "instance"]).default("group"),
  group_id: z.coerce.string().optional(),
  top_n: z.number().int().min(1).max(50).default(15),
  sort_by: z
    .enum([
      "storage_size",
      "job_artifacts_size",
      "packages_size",
      "repository_size",
      "container_registry_size",
    ])
    .default("storage_size"),
  max_projects_scanned: z.number().int().min(10).max(500).default(200),
});

export const AuditRunnerHealthSchema = z.object({
  scope: z.enum(["project", "group", "instance"]).default("group"),
  id: z.coerce.string().optional(),
  stale_days: z.number().int().min(1).max(365).default(14),
  max_runners: z.number().int().min(1).max(200).default(100),
});

export const AuditTokensAndAccessSchema = z.object({
  scope: z.enum(["project", "group", "instance"]).default("group"),
  id: z.coerce.string().optional(),
  expiring_within_days: z.number().int().min(1).max(365).default(30),
  inactive_days: z.number().int().min(1).max(730).default(90),
  flag_broad_scopes: z.boolean().default(true),
});

export const AuditSeatUtilizationSchema = z.object({
  inactive_days: z.number().int().min(7).max(730).default(90),
  include_bots: z.boolean().default(false),
  max_users: z.number().int().min(10).max(500).default(200),
});

export const PlanCleanupActionsSchema = z.object({
  target: z.enum(["expired_artifacts", "stale_registry_tags", "unused_tokens"]),
  scope: z.enum(["project", "group"]),
  id: z.coerce.string(),
  older_than_days: z.number().int().min(7).max(3650).default(90),
  keep_latest: z.number().int().min(1).max(50).default(5),
  max_items: z.number().int().min(1).max(100).default(50),
});

// Deferred to v3.8.1+ after Phase 0 HITL approval validation
export const ExecuteCleanupPlanSchema = z.object({
  plan_hash: z.string().regex(/^[a-f0-9]{64}$/),
  target: z.enum(["expired_artifacts", "stale_registry_tags", "unused_tokens"]),
  scope: z.enum(["project", "group"]),
  id: z.coerce.string(),
  item_ids: z.array(z.string()).min(1).max(50),
});
```

---

## Phase 4: Pillar 2 — Cross-Repo Impact & Decision Index (`impact`, `v3.9.0`)

### Two-Stage Sync & Query Architecture

1. **CLI incremental sync:** `zereight-mcp-gitlab index sync --group <id> [--since 90d] [--concurrency 4] [--max-projects 300]` indexes only projects whose `last_activity_at` or default-branch HEAD SHA changed since the prior run, storing three masked local datasets under `GITLAB_MCP_STATE_DIR`:
   - `ci_edges`: `.gitlab-ci.yml` `include: project/file`, `trigger: project`, and `needs: project` references.
   - `pkg_edges`: cross-repo dependency edges parsed from `package.json`, `go.mod`, `pyproject.toml`, `pom.xml`, and `Cargo.toml`.
   - `decision_records`: `CODEOWNERS` entries plus merged MR titles, descriptions, and resolved review thread conclusions.
2. **MCP query tools (`explicitOnly: true`):** `analyze_cross_repo_impact`, `search_org_decisions`, and `get_index_status`.

### Input Schemas (`schemas.ts`)

```ts
export const AnalyzeCrossRepoImpactSchema = z.object({
  project_id: z.coerce.string().describe("Upstream project ID or path"),
  file_or_package: z.string().min(1),
  max_depth: z.number().int().min(1).max(5).default(3),
  include_codeowners: z.boolean().default(true),
});

export const SearchOrgDecisionsSchema = z.object({
  query: z.string().min(2).max(200),
  group_id: z.coerce.string().optional(),
  project_id: z.coerce.string().optional(),
  since: z.string().optional().describe("ISO date YYYY-MM-DD"),
  limit: z.number().int().min(1).max(30).default(10),
});

export const GetIndexStatusSchema = z.object({
  group_id: z.coerce.string().optional(),
});
```

### Multi-Tenant & Freshness Guardrails

- **Local / single-tenant only:** Startup refuses `GITLAB_TOOLSETS=impact` when `REMOTE_AUTHORIZATION=true` or `GITLAB_MCP_OAUTH=true` to prevent cross-user visibility leaks from a shared local index.
- **Query-time allowlist enforcement:** Filter every indexed edge/record against `GITLAB_ALLOWED_PROJECT_IDS` before returning results.
- **Explicit staleness reporting:** Every query result includes `indexed_at` and skipped-project counts so agents never present stale index data as live truth.

---

## Phase 5: Pillar 4 — Air-Gapped Single Binary & Offline Bundle (`v3.10.0`)

### `GITLAB_AIRGAPPED=true` Contract

When enabled:

1. Forces `GITLAB_DISABLE_VERSION_CHECK=true`.
2. Unconditionally blocks online `api.osv.dev` calls even if `GITLAB_APPSEC_ALLOW_ONLINE_OSV=true`.
3. Enforces an outbound host allowlist in the shared HTTP layer permitting only configured `GITLAB_API_URL` host(s) and an explicitly configured `GITLAB_APPROVAL_WEBHOOK_URL` host (`AirgapNetworkBlockedError` for any other host).
4. Adds `zereight-mcp-gitlab doctor --airgap` to verify mTLS certs, CA chain, GitLab `/version` reachability, offline OSV DB readability, and zero non-allowlisted outbound traffic.

### Single-Binary Release Pipeline

- **Pre-implementation 1-week spike:** Benchmark Node.js SEA (Node 22 LTS) vs. Bun `build --compile` across `undici` + mTLS, `re2js`, closed-stderr stdio exit safety, startup latency, and binary size on `linux-x64`, `linux-arm64`, `darwin-arm64`, and `win-x64`.
- **Artifacts (`.github/workflows/binary-release.yml`):** Attach platform binaries, `SHA256SUMS.txt`, and a CycloneDX SBOM (`sbom.cdx.json`) to GitHub Releases without inflating the npm tarball.
- **Local-LLM validation:** Benchmark 10 MR-review and pipeline-forensics scenarios against 8B–32B local models (8k–32k context) using `GITLAB_TOOL_PROFILE=micro` + `GITLAB_MCP_COMPACT_RESULTS=true`.

---

## Security & Threat Model Matrix

| Threat                                                | Pillars | Controls                                                                                                                                                                                                                                                                                                         | Required verification                                                                                                                                       |
| ----------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prompt-injected destructive/admin calls               | 0, 3    | `admin` `explicitOnly: true`, `plan`/`execute` split, SHA-256 `plan_hash`, `execute_cleanup_plan` unconditionally requires `GITLAB_APPROVAL_MODE=elicitation\|webhook` even when `GITLAB_TOOL_POLICY_APPROVE` is unset (refuses `self-confirm`)                                                                  | Mock elicitation/webhook deny/timeout, `self-confirm` refusal, and mismatched `plan_hash` rejection tests                                                   |
| Secret leakage via logs, MR diffs, or local index     | 1, 2, 5 | Always-on built-in secret scrubber before every `state/store.ts` disk write and before truncation in `forensics` responses (even when `GITLAB_MASKING_ENABLED=false`), plus `MaskingEngine` custom rules when enabled; masked previews in `assess_mr_risk`; variable key-only diff in `diagnose_failed_pipeline` | Secret-bearing fixture asserts zero raw built-in secret strings in output and state files both with `GITLAB_MASKING_ENABLED=true` and with masking disabled |
| Private package name exfiltration                     | 4, 5    | `scan_mr_dependencies` defaults to `source: "offline"`; online OSV opt-in only; blocked in air-gapped mode                                                                                                                                                                                                       | Network spy asserts 0 external calls under default and air-gapped configs                                                                                   |
| ReDoS on adversarial CI files or diffs                | 1, 5    | `re2js` only (no backtracking native `RegExp`), strict input byte caps                                                                                                                                                                                                                                           | Adversarial repetition fixtures complete in `<50 ms`                                                                                                        |
| Internal SSRF via `.gitlab-ci.yml` `include: remote:` | 5       | Never fetch remote include URLs; same-instance project allowlist + `max_depth <= 5`                                                                                                                                                                                                                              | Fixture containing metadata/internal IPs triggers 0 fetches                                                                                                 |
| Cross-tenant leak from local index                    | 2       | Refuse `impact` under `REMOTE_AUTHORIZATION`/`GITLAB_MCP_OAUTH`; query-time `GITLAB_ALLOWED_PROJECT_IDS` filter                                                                                                                                                                                                  | Startup rejection test + allowlist filtering test                                                                                                           |
| mTLS key/passphrase exposure                          | 0, 4    | Error/URL redaction + audit-log key scrubbing + `0600` file warnings                                                                                                                                                                                                                                             | Forced TLS failure asserts zero key/passphrase leakage                                                                                                      |

---

## Release Milestones & Budget Impact

| Version                   | Scope                                                                                                                                       | New tools (`all` total) | Est. packed delta                | Required `approved` issues & doc sync                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`v3.6.0`**              | Phase 0 (`micro`, HITL approval, mTLS, `state/`) + Phase 1 (`forensics`)                                                                    | +3 (`294`)              | `+15–25 KB`                      | 2 issues (Phase 0 foundation, `forensics` toolset); `docs/tools/forensics.md`, 4-locale `README*.md`, `skills/gitlab-mcp/reference/pipelines.md`, token budget fixture (`micro` + `all`) |
| **`v3.7.0`**              | Phase 2 (`appsec`: `audit_ci_config`, `assess_mr_risk`, `scan_mr_dependencies`)                                                             | +3 (`297`)              | `+15–25 KB`                      | 1 issue (`appsec` toolset); `docs/tools/appsec.md`, `skills/gitlab-mcp/reference/vulnerability-triage.md`, 4-locale `README*.md`                                                         |
| **`v3.8.0`**              | Phase 3 (`admin` read-only + `plan_cleanup_actions`, `explicitOnly: true`)                                                                  | +5 (`all` stays `297`)  | `+12–18 KB`                      | 1 issue (`admin` toolset); `docs/tools/admin.md`, 4-locale `README*.md`; measure pack size gate for Phase 4 decision                                                                     |
| **`v3.8.1+`**             | Phase 3 follow-up (`execute_cleanup_plan`; unconditionally requires `elicitation\|webhook` even when `GITLAB_TOOL_POLICY_APPROVE` is unset) | +1 (`all` stays `297`)  | `+2–4 KB`                        | Separate approval PR after HITL field validation                                                                                                                                         |
| **`v3.9.0`**              | Phase 4 (`impact` + `index` CLI, `explicitOnly: true`)                                                                                      | +3 (`all` stays `297`)  | `+15–22 KB`                      | 1 issue (`impact` + `index` CLI); `docs/tools/impact.md`, `docs/getting-started/cli-arguments.md`, 4-locale `README*.md`                                                                 |
| **`v3.10.0`**             | Phase 5 (`GITLAB_AIRGAPPED`, `doctor --airgap`, single-binary release workflow)                                                             | +0 (`all` stays `297`)  | `+5–10 KB` (binaries on Release) | 1 issue (Air-gap & binary CI); `.github/workflows/binary-release.yml` (CODEOWNERS review), `docs/configuration/airgap.md`                                                                |
| **`v4.0.0`** _(optional)_ | Breaking-only candidates: promote `GITLAB_APPROVAL_MODE` default to `elicitation`; raise `engines.node` to `>=22` for `node:sqlite`         | —                       | —                                | Deprecation warnings in `v3.10.x` + `docs/migration/v3-to-v4.md`                                                                                                                         |
