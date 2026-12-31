import { z } from "zod";
import { coerceBooleanStringDefault } from "./coerce.js";

// --- CI/CD Failure Forensics schemas (opt-in `forensics` toolset, RFC #1315 / #1317) ---

export const SummarizeJobFailureSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.number().int().positive().describe("Failed GitLab job ID"),
  max_chars: z
    .number()
    .int()
    .min(400)
    .max(8000)
    .default(1800)
    .describe("Maximum characters for the failure excerpt (400-8000, default: 1800)"),
  context_lines: z
    .number()
    .int()
    .min(0)
    .max(30)
    .default(5)
    .describe("Lines of context around matched failure anchors (0-30, default: 5)"),
});

export const DiagnoseFailedPipelineSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_id: z.coerce.number().int().positive().describe("Failed pipeline ID"),
  max_failed_jobs: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(5)
    .describe("Maximum failed jobs to summarize, earliest stage first (1-10, default: 5)"),
  compare_with_last_green: coerceBooleanStringDefault(true).describe(
    "Compare against the most recent passing pipeline on the same ref or default branch (default: true)"
  ),
  include_flaky_history: coerceBooleanStringDefault(true).describe(
    "Classify failing tests using recent pipeline test reports and optional local state (default: true)"
  ),
  max_chars_per_job: z
    .number()
    .int()
    .min(300)
    .max(3000)
    .default(1000)
    .describe("Maximum excerpt characters per summarized failed job (300-3000, default: 1000)"),
});

export const GetFlakyTestsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  ref: z.string().optional().describe("Optional branch or tag ref to filter pipelines"),
  window_pipelines: z
    .number()
    .int()
    .min(5)
    .max(50)
    .default(20)
    .describe("Number of recent finished pipelines to inspect (5-50, default: 20)"),
  min_flip_count: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(2)
    .describe(
      "Minimum pass/fail transitions required to classify a test as known_flaky (1-20, default: 2)"
    ),
});

/**
 * Intentionally parses ONLY variable key metadata (`key` and optional `variable_type`).
 * Zod strips unknown fields by default so pipeline variable values are dropped at parse
 * time and never held, logged, persisted, or emitted by forensics tools.
 */
export const GitLabPipelineVariableKeySchema = z.object({
  key: z.string(),
  variable_type: z.string().optional(),
});

export const GitLabForensicsCompareSummarySchema = z.object({
  commits: z.array(z.unknown()).default([]),
  diffs: z
    .array(
      z.object({
        old_path: z.string().nullable().optional(),
        new_path: z.string().nullable().optional(),
      })
    )
    .default([]),
});

export const GitLabTestReportCaseSchema = z.object({
  status: z.string(),
  name: z.string().nullable().optional(),
  classname: z.string().nullable().optional(),
  file: z.string().nullable().optional(),
  execution_time: z.coerce.number().nullable().optional(),
  system_output: z.string().nullable().optional(),
});

export const GitLabTestReportSuiteSchema = z.object({
  name: z.string().nullable().optional(),
  total_count: z.coerce.number().optional(),
  failed_count: z.coerce.number().optional(),
  error_count: z.coerce.number().optional(),
  skipped_count: z.coerce.number().optional(),
  test_cases: z.array(GitLabTestReportCaseSchema).optional(),
});

export const GitLabPipelineTestReportSchema = z.object({
  total_count: z.coerce.number().optional(),
  failed_count: z.coerce.number().optional(),
  error_count: z.coerce.number().optional(),
  skipped_count: z.coerce.number().optional(),
  test_suites: z.array(GitLabTestReportSuiteSchema).optional(),
});

export type SummarizeJobFailureInput = z.infer<typeof SummarizeJobFailureSchema>;
export type DiagnoseFailedPipelineInput = z.infer<typeof DiagnoseFailedPipelineSchema>;
export type GetFlakyTestsInput = z.infer<typeof GetFlakyTestsSchema>;
export type GitLabPipelineVariableKey = z.infer<typeof GitLabPipelineVariableKeySchema>;
export type GitLabPipelineTestReport = z.infer<typeof GitLabPipelineTestReportSchema>;
