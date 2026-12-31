# CI/CD Forensics

Read-only CI/CD failure forensics — summarize failed job logs deterministically, diff failed pipelines against the last green baseline (variable key names only), and classify flaky tests.

!!! note "Feature toggle"
    Opt-in. Prefer `discover_tools` at runtime, or persist with `GITLAB_TOOLSETS=core,forensics`. An explicit GITLAB_TOOLSETS list replaces core; include core to keep the default set. If you already set `GITLAB_TOOLSETS`, append `forensics` to your existing list instead of replacing it (leave `GITLAB_TOOLSETS=all` unchanged). Avoid `GITLAB_TOOLSETS=all` (loads ~all schemas into tools/list).

## Tools in this group

- [`summarize_job_failure`](#summarize_job_failure) — 📖 Read-only
- [`diagnose_failed_pipeline`](#diagnose_failed_pipeline) — 📖 Read-only
- [`get_flaky_tests`](#get_flaky_tests) — 📖 Read-only

---

### `summarize_job_failure`

*📖 Read-only*

Summarize a failed CI job log into structured failure signals and a scrubbed excerpt. Strips ANSI and section markers, extracts failing tests/errors, and scrubs secrets before truncation. Prefer over raw `get_pipeline_job_output` when triaging failed jobs.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `job_id` | integer | ✓ | Failed GitLab job ID |
| `max_chars` | integer |  | Maximum characters for the failure excerpt (400-8000, default: 1800) |
| `context_lines` | integer |  | Lines of context around matched failure anchors (0-30, default: 5) |

### `diagnose_failed_pipeline`

*📖 Read-only*

Diagnose a failed CI pipeline by summarizing failed jobs, diffing against the last green pipeline, and classifying flaky tests. Summarizes earliest failed jobs, diffs against the last green pipeline (variable key names only, never values), and flags known flaky tests in one call.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `pipeline_id` | integer | ✓ | Failed pipeline ID |
| `max_failed_jobs` | integer |  | Maximum failed jobs to summarize, earliest stage first (1-10, default: 5) |
| `compare_with_last_green` | boolean |  | Compare against the most recent passing pipeline on the same ref or default branch (default: true) |
| `include_flaky_history` | boolean |  | Classify failing tests using recent pipeline test reports and optional local state (default: true) |
| `max_chars_per_job` | integer |  | Maximum excerpt characters per summarized failed job (300-3000, default: 1000) |

### `get_flaky_tests`

*📖 Read-only*

Classify failing tests across recent pipeline test reports as known_flaky, new_regression, or infra_error. Analyzes recent pipeline test reports (and optional GITLAB_MCP_STATE_DIR history) to separate known flaky tests from new regressions and infra errors.

**Parameters**

| Parameter | Type | Required | Description |
|---|---|:-:|---|
| `project_id` | string | ✓ | Project ID or URL-encoded path |
| `ref` | string |  | Optional branch or tag ref to filter pipelines |
| `window_pipelines` | integer |  | Number of recent finished pipelines to inspect (5-50, default: 20) |
| `min_flip_count` | integer |  | Minimum pass/fail transitions required to classify a test as known_flaky (1-20, default: 2) |
