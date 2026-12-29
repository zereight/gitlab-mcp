import { z } from "zod";
import {
  EXCLUDED_FILE_PATTERN_MAX_COUNT,
  EXCLUDED_FILE_PATTERN_MAX_LENGTH,
} from "./utils/helpers.js";
import { FILE_CONTENTS_MAX_LINES } from "./utils/file-line-range.js";
import { omitIncompleteMergeRequestPosition } from "./utils/merge-request-position.js";

// Helper: coerce a JSON-stringified array to an actual array.
// LLMs sometimes send '["a", "b"]' (string) instead of ["a", "b"] (array).
const coerceStringArray = z.preprocess(val => {
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* not JSON, fall through */
    }
  }
  return val;
}, z.array(z.string()));

// Helper: boolean tool argument that also accepts "true"/"false" and 1/0 (string or number).
// Use this instead of z.coerce.boolean() for tool inputs: Boolean("false") === true.
const parseBooleanString = (val: unknown) => {
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  if (val === 1) return true;
  if (val === 0) return false;
  return val;
};

const coerceBooleanString = z.preprocess(parseBooleanString, z.boolean());

// Same as coerceBooleanString with a default; the default stays visible in the tool's JSON schema.
const coerceBooleanStringDefault = (value: boolean) =>
  z.preprocess(parseBooleanString, z.boolean().default(value));

// Base schemas for common types
export const GitLabAuthorSchema = z.object({
  name: z.string(),
  email: z.string(),
  date: z.string(),
});

// Pipeline related schemas
export const GitLabPipelineSchema = z.object({
  id: z.coerce.string(),
  project_id: z.coerce.string(),
  sha: z.string(),
  ref: z.string(),
  status: z.string(),
  source: z.string().optional(),
  created_at: z.string(),
  updated_at: z.string(),
  web_url: z.string(),
  duration: z.coerce.number().nullable().optional(),
  started_at: z.string().nullable().optional(),
  finished_at: z.string().nullable().optional(),
  coverage: z.coerce.number().nullable().optional(),
  user: z
    .object({
      id: z.coerce.string(),
      name: z.string(),
      username: z.string(),
      avatar_url: z.string().nullable().optional(),
    })
    .optional(),
  detailed_status: z
    .object({
      icon: z.string().optional(),
      text: z.string().optional(),
      label: z.string().optional(),
      group: z.string().optional(),
      tooltip: z.string().optional(),
      has_details: z.coerce.boolean().optional(),
      details_path: z.string().optional(),
      illustration: z
        .object({
          image: z.string().optional(),
          size: z.string().optional(),
          title: z.string().optional(),
        })
        .nullable()
        .optional(),
      favicon: z.string().optional(),
    })
    .optional(),
});

// Pipeline job related schemas
export const GitLabPipelineJobSchema = z.object({
  id: z.coerce.string(),
  status: z.string(),
  stage: z.string(),
  name: z.string(),
  ref: z.string(),
  tag: z.coerce.boolean(),
  coverage: z.coerce.number().nullable().optional(),
  created_at: z.string(),
  started_at: z.string().nullable().optional(),
  finished_at: z.string().nullable().optional(),
  duration: z.coerce.number().nullable().optional(),
  queued_duration: z.coerce.number().nullable().optional(),
  failure_reason: z.string().nullable().optional(),
  user: z
    .object({
      id: z.coerce.string(),
      name: z.string(),
      username: z.string(),
      avatar_url: z.string().nullable().optional(),
    })
    .optional(),
  commit: z
    .object({
      id: z.string(),
      short_id: z.string(),
      title: z.string(),
      author_name: z.string(),
      author_email: z.string(),
    })
    .optional(),
  pipeline: z
    .object({
      id: z.coerce.string(),
      project_id: z.coerce.string(),
      status: z.string(),
      ref: z.string(),
      sha: z.string(),
    })
    .optional(),
  web_url: z.string().optional(),
  allow_failure: z.coerce.boolean().optional(),
  retried: z.coerce.boolean().optional(),
  when: z.string().optional(),
  needs: z.array(z.unknown()).optional(),
  tag_list: z.array(z.string()).optional(),
  runner: z
    .object({
      id: z.coerce.string().optional(),
      description: z.string().nullable().optional(),
      active: z.coerce.boolean().optional(),
      is_shared: z.coerce.boolean().optional(),
      runner_type: z.string().optional(),
    })
    .nullable()
    .optional(),
});

// Pipeline trigger job (bridge) schema
export const GitLabPipelineTriggerJobSchema = z.object({
  id: z.coerce.string(),
  status: z.string(),
  stage: z.string(),
  name: z.string(),
  ref: z.string(),
  tag: z.coerce.boolean(),
  coverage: z.coerce.number().nullable().optional(),
  created_at: z.string(),
  started_at: z.string().nullable().optional(),
  finished_at: z.string().nullable().optional(),
  duration: z.coerce.number().nullable().optional(),
  queued_duration: z.coerce.number().nullable().optional(),
  user: z
    .object({
      id: z.coerce.string(),
      name: z.string(),
      username: z.string(),
      avatar_url: z.string().nullable().optional(),
    })
    .optional(),
  commit: z
    .object({
      id: z.string(),
      short_id: z.string(),
      title: z.string(),
      author_name: z.string(),
      author_email: z.string(),
    })
    .optional(),
  pipeline: z
    .object({
      id: z.coerce.string(),
      project_id: z.coerce.string(),
      status: z.string(),
      ref: z.string(),
      sha: z.string(),
      created_at: z.string().optional(),
      updated_at: z.string().optional(),
      web_url: z.string().optional(),
    })
    .optional(),
  web_url: z.string().optional(),
  allow_failure: z.coerce.boolean().optional(),
  archived: z.coerce.boolean().optional(),
  source: z.string().optional(),
  erased_at: z.string().nullable().optional(),
  project: z
    .object({
      ci_job_token_scope_enabled: z.coerce.boolean().optional(),
    })
    .optional(),
  downstream_pipeline: z
    .object({
      id: z.coerce.string(),
      sha: z.string(),
      ref: z.string(),
      status: z.string(),
      created_at: z.string(),
      updated_at: z.string(),
      web_url: z.string(),
    })
    .nullable()
    .optional(),
});

// Shared base schema for various pagination options
// See https://docs.gitlab.com/api/rest/#pagination
export const PaginationOptionsSchema = z.object({
  page: z.coerce.number().optional().describe("Page number (default 1)"),
  per_page: z.coerce.number().optional().describe("Items per page (max 100, default 20)"),
});

// Schema for listing pipelines
export const ListPipelinesSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    scope: z
      .enum(["running", "pending", "finished", "branches", "tags"])
      .optional()
      .describe("The scope of pipelines"),
    status: z
      .enum([
        "created",
        "waiting_for_resource",
        "preparing",
        "pending",
        "running",
        "success",
        "failed",
        "canceled",
        "skipped",
        "manual",
        "scheduled",
      ])
      .optional()
      .describe("The status of pipelines"),
    ref: z.string().optional().describe("The ref of pipelines"),
    sha: z.string().optional().describe("The SHA of pipelines"),
    yaml_errors: coerceBooleanString
      .optional()
      .describe("Returns pipelines with invalid configurations"),
    username: z.string().optional().describe("The username of the user who triggered pipelines"),
    updated_after: z
      .string()
      .optional()
      .describe("Return pipelines updated after the specified date"),
    updated_before: z
      .string()
      .optional()
      .describe("Return pipelines updated before the specified date"),
    order_by: z
      .enum(["id", "status", "ref", "updated_at", "user_id"])
      .optional()
      .describe("Order pipelines by"),
    sort: z.enum(["asc", "desc"]).optional().describe("Sort pipelines"),
  })
  .merge(PaginationOptionsSchema);

// Schema for getting a specific pipeline
export const GetPipelineSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_id: z.coerce.string().describe("The ID of the pipeline"),
});

// https://docs.gitlab.com/api/runners/#list-all-of-a-projects-runners
export const ListProjectRunnersSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    type: z
      .enum(["instance_type", "group_type", "project_type"])
      .optional()
      .describe("Runner type: instance_type, group_type, or project_type"),
    status: z
      .enum(["online", "offline", "stale", "never_contacted", "active", "paused"])
      .optional()
      .describe(
        "Runner status: online, offline, stale, or never_contacted. active and paused are deprecated; use the paused filter instead. offline may also include stale runners"
      ),
    paused: z
      .boolean()
      .optional()
      .describe(
        "true returns only runners ignoring new jobs; false returns only runners accepting new jobs"
      ),
    tag_list: z
      .array(z.string())
      .optional()
      .describe("Runner tags that must match. Sent to GitLab as a comma-separated tag_list"),
  })
  .merge(PaginationOptionsSchema);

// https://docs.gitlab.com/api/runners/#retrieve-runners-details
export const GetRunnerSchema = z.object({
  runner_id: z.coerce.string().describe("The ID of the runner"),
  project_id: z.coerce
    .string()
    .optional()
    .describe(
      "Project ID or URL-encoded path used to verify the runner is on that project's runner list. Required when GITLAB_ALLOWED_PROJECT_IDS or a session project scope lists more than one project."
    ),
});

export const GetPipelineVariablesSchema = GetPipelineSchema.merge(PaginationOptionsSchema);
export const UpdatePipelineMetadataSchema = GetPipelineSchema.extend({
  name: z.string().min(1).describe("New pipeline name"),
});
export const DeletePipelineSchema = GetPipelineSchema;
export const PipelineReportSchema = GetPipelineSchema.merge(PaginationOptionsSchema);
export const PlayPipelineJobsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_ids: z
    .array(z.coerce.string())
    .min(1)
    .refine((jobIds) => new Set(jobIds).size === jobIds.length, "job_ids must not contain duplicates")
    .describe("Job IDs to play, in dependency order"),
  job_variables_attributes: z
    .array(z.object({ key: z.string(), value: z.string() }))
    .optional()
    .describe("Custom job variables to use when running each job"),
  timeout_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(600)
    .optional()
    .describe(
      "Maximum seconds to wait for each job to reach a terminal status (applied per job; total duration scales with the batch size)"
    ),
  poll_interval_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe("Seconds between status polls while waiting for each job"),
});

export const GitLabMergeRequestPipelineSchema = z.object({
  id: z.coerce.string(),
  sha: z.string(),
  ref: z.string(),
  status: z.string(),
  project_id: z.coerce.string().optional(),
  source: z.string().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  web_url: z.string().optional(),
});

// Schema for listing jobs in a pipeline
export const ListPipelineJobsSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    pipeline_id: z.coerce.string().describe("The ID of the pipeline"),
    scope: z
      .enum(["created", "pending", "running", "failed", "success", "canceled", "skipped", "manual"])
      .optional()
      .describe("The scope of jobs to show"),
    include_retried: coerceBooleanString.optional().describe("Whether to include retried jobs"),
  })
  .merge(PaginationOptionsSchema);

// Schema for listing trigger jobs (bridges) in a pipeline
export const ListPipelineTriggerJobsSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    pipeline_id: z.coerce.string().describe("The ID of the pipeline"),
    scope: z
      // https://docs.gitlab.com/api/jobs/#job-status-values
      .enum([
        "canceled",
        "canceling",
        "created",
        "failed",
        "manual",
        "pending",
        "preparing",
        "running",
        "scheduled",
        "skipped",
        "success",
        "waiting_for_resource",
      ])
      .optional()
      .describe("The scope of trigger jobs to show"),
  })
  .merge(PaginationOptionsSchema);

export const GitLabCiLintResultSchema = z.object({
  valid: z.coerce.boolean(),
  errors: z.array(z.string()),
  warnings: z.array(z.string()).optional(),
  // GitLab sends null (not an omitted field) for both when the config is
  // invalid, which is exactly when this tool is called. See #638.
  merged_yaml: z.string().nullish(),
  includes: z.array(z.unknown()).nullish(),
  jobs: z.array(z.unknown()).optional(),
});

export const ValidateCiLintSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  content: z.string().describe("GitLab CI/CD YAML content to validate"),
  dry_run: coerceBooleanString.optional().describe("Run pipeline creation simulation"),
  include_jobs: coerceBooleanString.optional().describe("Include jobs in the lint response"),
  ref: z.string().optional().describe("Branch or tag context for dry_run validation"),
});

export const ValidateProjectCiLintSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  content_ref: z
    .string()
    .optional()
    .describe("Commit SHA, branch, or tag to read the existing CI config from"),
  dry_run: coerceBooleanString.optional().describe("Run pipeline creation simulation"),
  dry_run_ref: z.string().optional().describe("Branch or tag context for dry_run validation"),
  include_jobs: coerceBooleanString.optional().describe("Include jobs in the lint response"),
});

const CiCatalogResourceSortSchema = z.enum([
  "CREATED_ASC",
  "CREATED_DESC",
  "LATEST_RELEASED_AT_ASC",
  "LATEST_RELEASED_AT_DESC",
  "NAME_ASC",
  "NAME_DESC",
  "STAR_COUNT_ASC",
  "STAR_COUNT_DESC",
  "USAGE_COUNT_ASC",
  "USAGE_COUNT_DESC",
]);

const CiCatalogResourceVerificationLevelSchema = z.enum([
  "GITLAB_MAINTAINED",
  "GITLAB_PARTNER_MAINTAINED",
  "UNVERIFIED",
  "VERIFIED_CREATOR_MAINTAINED",
  "VERIFIED_CREATOR_SELF_MANAGED",
]);

export const ListCiCatalogResourcesSchema = z.object({
  search: z.string().optional().describe("Search catalog resources by name or description"),
  first: z.coerce.number().int().min(1).max(100).optional().describe("Number of resources to return (default: 20, max: 100)"),
  after: z.string().optional().describe("GraphQL cursor for the next page"),
  group_ids: z.array(z.string()).optional().describe("Filter to catalog resources in these group IDs"),
  scope: z.enum(["ALL", "NAMESPACES"]).optional().describe("Catalog resource scope"),
  sort: CiCatalogResourceSortSchema.optional().describe("Sort order"),
  topics: z.array(z.string()).optional().describe("Filter by project topic names"),
  verification_level: CiCatalogResourceVerificationLevelSchema.optional().describe("Filter by verification level"),
});

const GetCiCatalogResourceOptionsSchema = z.object({
  version_limit: z.coerce.number().int().min(1).max(20).optional().describe("Number of versions to include (default: 5, max: 20)"),
  component_limit: z.coerce.number().int().min(1).max(50).optional().describe("Number of components per version to include (default: 20, max: 50)"),
  component_name: z.string().optional().describe("Filter returned components by component name"),
  include_readme: coerceBooleanString.optional().describe("Include version README content"),
});

export const GetCiCatalogResourceSchema = z.union([
  GetCiCatalogResourceOptionsSchema.extend({
    id: z.string().min(1).describe("CI/CD Catalog resource global ID. Required when full_path is omitted."),
    full_path: z.string().min(1).optional().describe("CI/CD Catalog resource full project path. Required when id is omitted."),
  }),
  GetCiCatalogResourceOptionsSchema.extend({
    id: z.string().min(1).optional().describe("CI/CD Catalog resource global ID. Required when full_path is omitted."),
    full_path: z.string().min(1).describe("CI/CD Catalog resource full project path. Required when id is omitted."),
  }),
]).refine(args => Boolean(args.id) !== Boolean(args.full_path), {
  message: "Provide exactly one of id or full_path",
});

// Deployment related schemas
const GitLabDeploymentApprovalUserSchema = z.object({
  id: z.coerce.string().optional(),
  username: z.string().optional(),
  name: z.string().optional(),
  state: z.string().optional(),
  avatar_url: z.string().nullable().optional(),
  web_url: z.string().optional(),
});

const GitLabDeploymentApprovalSchema = z.object({
  user: GitLabDeploymentApprovalUserSchema.optional(),
  status: z.string().optional(),
  created_at: z.string().optional(),
  comment: z.string().nullable().optional(),
});

const GitLabDeploymentApprovalRuleSchema = z.object({
  user_id: z.coerce.string().nullable().optional(),
  group_id: z.coerce.string().nullable().optional(),
  access_level: z.coerce.number().nullable().optional(),
  access_level_description: z.string().nullable().optional(),
  required_approvals: z.coerce.number().optional(),
  deployment_approvals: z.array(GitLabDeploymentApprovalSchema).optional(),
});

export const GitLabDeploymentSchema = z.object({
  id: z.coerce.string(),
  iid: z.coerce.string().optional(),
  status: z.string(),
  ref: z.string().optional(),
  sha: z.string(),
  created_at: z.string(),
  updated_at: z.string().optional(),
  finished_at: z.string().nullable().optional(),
  environment: z
    .object({
      id: z.coerce.string().optional(),
      name: z.string(),
      slug: z.string().optional(),
      external_url: z.string().nullable().optional(),
      state: z.string().optional(),
      tier: z.string().optional(),
    })
    .optional(),
  deployable: z
    .object({
      id: z.coerce.string().optional(),
      name: z.string().optional(),
      status: z.string().optional(),
      stage: z.string().optional(),
      web_url: z.string().optional(),
      pipeline: z
        .object({
          id: z.coerce.string().optional(),
          status: z.string().optional(),
          ref: z.string().optional(),
          sha: z.string().optional(),
          web_url: z.string().optional(),
        })
        .optional(),
    })
    .nullable()
    .optional(),
  user: z
    .object({
      id: z.coerce.string().optional(),
      username: z.string().optional(),
      name: z.string().optional(),
      avatar_url: z.string().nullable().optional(),
    })
    .optional(),
  web_url: z.string().optional(),
  pending_approval_count: z.coerce.number().optional(),
  approvals: z.array(GitLabDeploymentApprovalSchema).optional(),
  approval_summary: z
    .object({ rules: z.array(GitLabDeploymentApprovalRuleSchema).optional() })
    .optional(),
});

export const ListDeploymentsSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    environment: z.string().optional().describe("Filter by environment name"),
    ref: z.string().optional().describe("Filter by ref"),
    sha: z
      .string()
      .optional()
      .describe("Filter by commit SHA (if supported by your GitLab version)"),
    status: z.string().optional().describe("Filter by deployment status"),
    updated_after: z
      .string()
      .optional()
      .describe("Return deployments updated after the specified date"),
    updated_before: z
      .string()
      .optional()
      .describe("Return deployments updated before the specified date"),
    order_by: z
      .enum(["id", "iid", "created_at", "updated_at", "ref", "status", "environment"])
      .optional()
      .describe("Order deployments by"),
    sort: z.enum(["asc", "desc"]).optional().describe("Sort deployments"),
  })
  .merge(PaginationOptionsSchema);

export const GetDeploymentSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  deployment_id: z.coerce.string().describe("The ID of the deployment"),
});
export const CreateDeploymentSchema = z.object({
  project_id: z.coerce.string(), environment: z.string(), sha: z.string(), ref: z.string(),
  tag: z.boolean(), status: z.enum(["running", "success", "failed", "canceled"]),
});
export const UpdateDeploymentSchema = GetDeploymentSchema.extend({
  status: z.enum(["running", "success", "failed", "canceled"]),
});
export const DeploymentApprovalSchema = GetDeploymentSchema.extend({
  status: z.enum(["approved", "rejected"]),
  comment: z.string().optional(),
  represented_as: z.string().optional(),
});
export const ListDeploymentMergeRequestsSchema = GetDeploymentSchema.merge(PaginationOptionsSchema);

// Environment related schemas
const GitLabEnvironmentLastDeploymentSchema = z.object({
  id: z.coerce.string().optional(),
  iid: z.coerce.string().optional(),
  status: z.string().optional(),
  ref: z.string().optional(),
  sha: z.string().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  web_url: z.string().optional(),
});

export const GitLabEnvironmentSchema = z.object({
  id: z.coerce.string(),
  name: z.string(),
  slug: z.string().optional(),
  external_url: z.string().nullable().optional(),
  state: z.string().optional(),
  tier: z.string().optional(),
  environment_type: z.string().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  auto_stop_at: z.string().nullable().optional(),
  enable_advanced_logs_querying: z.coerce.boolean().optional(),
  logs_api_path: z.string().optional(),
  web_url: z.string().optional(),
  last_deployment: GitLabEnvironmentLastDeploymentSchema.nullable().optional(),
});

export const ListEnvironmentsSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    name: z.string().optional().describe("Return environments with this exact name"),
    search: z.string().optional().describe("Search environments by name"),
    states: z.enum(["available", "stopped"]).optional().describe("Filter environments by state"),
  })
  .merge(PaginationOptionsSchema);

export const GetEnvironmentSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  environment_id: z.coerce.string().describe("The ID of the environment"),
});
export const UpdateEnvironmentSchema = GetEnvironmentSchema.extend({
  external_url: z.string().url().nullable().optional(),
  tier: z.enum(["production", "staging", "testing", "development", "other"]).optional(),
  auto_stop_setting: z.enum(["always", "with_action"]).optional(),
});
export const StopEnvironmentSchema = GetEnvironmentSchema.extend({ force: coerceBooleanString.optional() });
export const StopStaleEnvironmentsSchema = z.object({ project_id: z.coerce.string(), before: z.string() });
export const DeleteReviewAppEnvironmentsSchema = z.object({
  project_id: z.coerce.string(), before: z.string().optional(), limit: z.coerce.number().optional(),
  dry_run: coerceBooleanString
    .optional()
    .describe("Preview the cleanup when true (default); set to false to schedule deletion one week later"),
});
export const PipelineTriggerIdSchema = z.object({ project_id: z.coerce.string(), trigger_id: z.coerce.string() });
export const ListPipelineTriggersSchema = z.object({ project_id: z.coerce.string() });
export const CreatePipelineTriggerSchema = z.object({ project_id: z.coerce.string(), description: z.string() });
export const UpdatePipelineTriggerSchema = PipelineTriggerIdSchema.extend({ description: z.string() });
export const TriggerPipelineSchema = z.object({
  project_id: z.coerce.string(), token: z.string(), ref: z.string(),
  variables: z.record(z.string(), z.string()).optional(),
  inputs: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Structured pipeline inputs; supported from GitLab 17.10 behind a feature flag and generally available from GitLab 18.1. Omit on older GitLab versions."),
});

// Schema for creating a new pipeline
export const CreatePipelineSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  ref: z.string().describe("The branch or tag to run the pipeline on"),
  variables: z
    .array(
      z.object({
        key: z.string().describe("The key of the variable"),
        value: z.string().describe("The value of the variable"),
      })
    )
    .optional()
    .describe("An array of variables to use for the pipeline"),
  inputs: z
    .record(z.string(), z.string())
    .optional()
    .describe("Input parameters for the pipeline (key-value pairs for spec:inputs)"),
});

// Schema for retrying a pipeline
export const RetryPipelineSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_id: z.coerce.string().describe("The ID of the pipeline to retry"),
});

// Schema for canceling a pipeline
export const CancelPipelineSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_id: z.coerce.string().describe("The ID of the pipeline to cancel"),
});

// --- Pipeline schedule related schemas ---

export const GitLabPipelineScheduleVariableSchema = z.object({
  key: z.string(),
  value: z.string().nullable(),
  variable_type: z.enum(["env_var", "file"]).optional(),
  raw: z.coerce.boolean().optional(),
});

export const GitLabPipelineScheduleSchema = z.object({
  id: z.coerce.string(),
  description: z.string(),
  ref: z.string().nullable().optional(),
  cron: z.string(),
  cron_timezone: z.string().optional(),
  next_run_at: z.string().nullable().optional(),
  active: z.coerce.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
  owner: z
    .object({
      id: z.coerce.string(),
      name: z.string().optional(),
      username: z.string().optional(),
      state: z.string().optional(),
      avatar_url: z.string().nullable().optional(),
      web_url: z.string().optional(),
    })
    .nullable()
    .optional(),
  last_pipeline: z
    .object({
      id: z.coerce.string(),
      sha: z.string().optional(),
      ref: z.string().optional(),
      status: z.string().optional(),
    })
    .nullable()
    .optional(),
  // Only returned to Maintainers/Owners or the schedule owner.
  variables: z.array(GitLabPipelineScheduleVariableSchema).optional(),
  inputs: z
    .array(
      z.object({
        name: z.string(),
        // Optional: Zod 4 rejects a missing key on required unknown (Zod 3 accepted it),
        // and schedule inputs is a new API surface (18.1+) whose response shape is still settling.
        value: z.unknown().optional(),
      })
    )
    .optional(),
});

// GitLab answers POST .../play with `{"message": "201 Created"}` rather than the pipeline.
export const GitLabPipelineSchedulePlayResultSchema = z.object({
  message: z.string().optional(),
});

// A CI/CD input is typed string, number, boolean, or array — a map is not a
// top-level input type, though array items may themselves be maps or sequences.
const pipelineScheduleInputValue = z
  .union([z.string(), z.number(), z.boolean(), z.array(z.unknown())])
  .describe(
    "The value of the input; a string, number, boolean, or array whose items may be scalars, sequences, or maps"
  );

// Schema for listing pipeline schedules
export const ListPipelineSchedulesSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    scope: z
      .enum(["active", "inactive"])
      .optional()
      .describe("Return only active or only inactive pipeline schedules"),
  })
  .merge(PaginationOptionsSchema);

// Schema for getting a specific pipeline schedule
export const GetPipelineScheduleSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule"),
});

// Schema for listing the pipelines a schedule has triggered
export const ListPipelineSchedulePipelinesSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule"),
    scope: z
      .enum(["running", "pending", "finished", "branches", "tags"])
      .optional()
      .describe("The scope of pipelines"),
    status: z
      .enum([
        "created",
        "waiting_for_resource",
        "preparing",
        "waiting_for_callback",
        "pending",
        "running",
        "success",
        "failed",
        "canceling",
        "canceled",
        "skipped",
        "manual",
        "scheduled",
      ])
      .optional()
      .describe("The status of pipelines"),
    sort: z.enum(["asc", "desc"]).optional().describe("Sort pipelines (default: asc)"),
    updated_after: z
      .string()
      .optional()
      .describe("Return pipelines updated after the specified ISO 8601 date"),
    updated_before: z
      .string()
      .optional()
      .describe("Return pipelines updated before the specified ISO 8601 date"),
    created_after: z
      .string()
      .optional()
      .describe("Return pipelines created after the specified ISO 8601 date"),
    created_before: z
      .string()
      .optional()
      .describe("Return pipelines created before the specified ISO 8601 date"),
  })
  .merge(PaginationOptionsSchema);

// Schema for creating a pipeline schedule
export const CreatePipelineScheduleSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  description: z.string().describe("The description of the pipeline schedule"),
  ref: z
    .string()
    .describe(
      "The branch or tag the scheduled pipeline runs on. Use the full ref (e.g. 'refs/heads/main') when a branch and tag share a name"
    ),
  cron: z.string().describe("The cron schedule expression, for example `0 1 * * *`"),
  cron_timezone: z
    .string()
    .optional()
    .describe("The time zone for the cron expression, for example 'UTC' (default) or 'Asia/Tokyo'"),
  active: coerceBooleanString
    .optional()
    .describe("Whether the pipeline schedule is active (default: true)"),
  inputs: z
    .array(
      z.object({
        name: z.string().describe("The name of a 'spec:inputs' entry in the CI/CD configuration"),
        value: pipelineScheduleInputValue,
      })
    )
    .optional()
    .describe(
      'Inputs passed to the scheduled pipeline, each an object with `name` (a `spec:inputs` entry) and `value` (a string, number, boolean, or array) — for example [{"name": "deploy_strategy", "value": "blue-green"}]. Requires GitLab 18.1 or later'
    ),
});

// Schema for updating a pipeline schedule
export const UpdatePipelineScheduleSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule to update"),
  description: z.string().optional().describe("The new description of the pipeline schedule"),
  ref: z
    .string()
    .optional()
    .describe(
      "The new branch or tag the scheduled pipeline runs on. Use the full ref (e.g. 'refs/heads/main') when a branch and tag share a name"
    ),
  cron: z.string().optional().describe("The new cron schedule expression, for example `0 1 * * *`"),
  cron_timezone: z
    .string()
    .optional()
    .describe("The new time zone for the cron expression, for example 'UTC' or 'Asia/Tokyo'"),
  active: coerceBooleanString.optional().describe("Whether the pipeline schedule is active"),
  inputs: z
    .array(
      z.object({
        name: z.string().describe("The name of a 'spec:inputs' entry in the CI/CD configuration"),
        value: pipelineScheduleInputValue.optional(),
        destroy: coerceBooleanString
          .optional()
          .describe("Set to true to remove this input from the schedule"),
      })
    )
    .optional()
    .describe(
      'Inputs to add or change, each an object with `name` and `value`; to remove one, pass its `name` with `destroy` set to true — for example [{"name": "deploy_strategy", "destroy": true}]. Requires GitLab 18.1 or later'
    ),
});

// Schema for deleting a pipeline schedule
export const DeletePipelineScheduleSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule to delete"),
});

// Schema for running a pipeline schedule immediately
export const PlayPipelineScheduleSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule to run"),
});

// Schema for taking ownership of a pipeline schedule
export const TakeOwnershipPipelineScheduleSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce
    .string()
    .describe("The ID of the pipeline schedule to take ownership of"),
});

// Schema for getting a pipeline schedule variable
export const GetPipelineScheduleVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule"),
  key: z.string().describe("The key of the variable"),
});

// Schema for creating a pipeline schedule variable
export const CreatePipelineScheduleVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule"),
  key: z
    .string()
    .max(255)
    .regex(/^[A-Za-z0-9_]+$/)
    .describe("The key of the variable (max 255 characters, must match /[a-zA-Z0-9_]+/)"),
  value: z.string().describe("The value of the variable"),
  variable_type: z
    .enum(["env_var", "file"])
    .optional()
    .describe("The type of variable: 'env_var' (default) or 'file'"),
});

// Schema for updating a pipeline schedule variable
export const UpdatePipelineScheduleVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule"),
  key: z.string().describe("The key of the variable to update"),
  value: z.string().describe("The new value of the variable"),
  variable_type: z
    .enum(["env_var", "file"])
    .optional()
    .describe("The type of variable: 'env_var' or 'file'"),
});

// Schema for deleting a pipeline schedule variable
export const DeletePipelineScheduleVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  pipeline_schedule_id: z.coerce.string().describe("The ID of the pipeline schedule"),
  key: z.string().describe("The key of the variable to delete"),
});

// Schema for the input parameters for pipeline job operations
export const GetPipelineJobOutputSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
  limit: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Maximum number of lines to return from the end of the log (default/max: 1000). Ignored when pattern is set."
    ),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "Number of lines to skip from the end of the log (default: 0). Ignored when pattern is set."
    ),
  pattern: z
    .string()
    .max(500)
    .optional()
    .describe(
      "Substring to search for in the full job log. When set, the full log (only its last 10,000,000 characters when longer) is searched and limit and offset are ignored. Empty is treated as omitted. Maximum 500 characters."
    ),
  regex: z
    .boolean()
    .optional()
    .describe(
      "When true, treat pattern as an RE2 regular expression, matched in linear time. Backreferences and lookaround are not supported. Invalid, unsupported or overly complex expressions return an error. Default: false."
    ),
  case_sensitive: z
    .boolean()
    .optional()
    .describe(
      "Match case when true. Default: false (case-insensitive). Used only when pattern is set."
    ),
  context_lines: z.coerce
    .number()
    .int()
    .min(0)
    .max(50)
    .optional()
    .describe(
      "Lines of context before and after each match (default: 5, maximum: 50). Overlapping windows are merged. Used only when pattern is set."
    ),
  max_matches: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Maximum number of matches to return (default: 20, maximum: 100). total_matches still counts every hit and truncated is true when more exist. Used only when pattern is set."
    ),
});

// Schema for pipeline job control operations
export const PipelineJobControlSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
});

// Schema for running a manual job
export const PlayPipelineJobSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
  job_variables_attributes: z
    .array(
      z.object({
        key: z.string().describe("Variable key"),
        value: z.string().describe("Variable value"),
      })
    )
    .optional()
    .describe("Custom job variables to use when running the job"),
  job_inputs: z.record(z.string(), z.unknown()).optional().describe("Typed job input values"),
});

// Schema for retrying a job
export const RetryPipelineJobSchema = PipelineJobControlSchema.extend({
  job_inputs: z.record(z.string(), z.unknown()).optional().describe("Typed job input values"),
});

// Schema for canceling a job
export const CancelPipelineJobSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
  force: coerceBooleanString.optional().describe("Force cancellation of the job"),
});
export const ErasePipelineJobSchema = PipelineJobControlSchema;
export const WaitForPipelineSchema = GetPipelineSchema.extend({
  timeout_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(600)
    .optional()
    .describe("Maximum seconds to wait for this pipeline to reach a terminal status"),
  poll_interval_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe("Seconds between status polls while waiting for this pipeline"),
});
export const WaitForPipelineJobSchema = PipelineJobControlSchema.extend({
  timeout_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(600)
    .optional()
    .describe("Maximum seconds to wait for this job to reach a terminal status"),
  poll_interval_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe("Seconds between status polls while waiting for this job"),
});

// User schemas
export const GitLabUserSchema = z.object({
  username: z.string().optional(), // Changed from login to match GitLab API
  id: z.coerce.string(),
  name: z.string().optional(),
  avatar_url: z.string().nullable().optional(),
  web_url: z.string().optional(), // Changed from html_url to match GitLab API
});

export const GetUsersSchema = z.object({
  usernames: z.array(z.string()).describe("Array of usernames to search for"),
});

export const GitLabUsersResponseSchema = z.record(
  z.string(),
  z
    .object({
      id: z.coerce.string(),
      username: z.string(),
      name: z.string(),
      avatar_url: z.string().nullable(),
      web_url: z.string(),
    })
    .nullable()
);

export const GetUserSchema = z.object({
  user_id: z.coerce.string().describe("The ID of the user"),
});

export const GitLabUserFullSchema = z
  .object({
    id: z.coerce.string(),
    username: z.string(),
    name: z.string(),
    state: z.string(),
    avatar_url: z.string().nullable(),
    web_url: z.string(),
    created_at: z.string(),
    bio: z.string().nullable(),
    location: z.string().nullable(),
    public_email: z.string().nullable(),
    website_url: z.string().nullable(),
    organization: z.string().nullable(),
    job_title: z.string().nullable(),
    pronouns: z.string().nullable(),
    bot: z.boolean().optional(),
    work_information: z.string().nullable(),
    followers: z.number().optional(),
    following: z.number().optional(),
    is_followed: z.boolean().optional(),
    local_time: z.string().nullable().optional(),
    last_sign_in_at: z.string().nullable().optional(),
    confirmed_at: z.string().nullable().optional(),
    last_activity_on: z.string().nullable().optional(),
    email: z.string().nullable().optional(),
    theme_id: z.number().nullable().optional(),
    color_scheme_id: z.number().nullable().optional(),
    projects_limit: z.number().nullable().optional(),
    current_sign_in_at: z.string().nullable().optional(),
    identities: z
      .array(
        z.object({
          provider: z.string(),
          extern_uid: z.string(),
        })
      )
      .optional(),
    can_create_group: z.boolean().nullable().optional(),
    can_create_project: z.boolean().nullable().optional(),
    two_factor_enabled: z.boolean().nullable().optional(),
    external: z.boolean().nullable().optional(),
    private_profile: z.boolean().nullable().optional(),
    is_admin: z.boolean().nullable().optional(),
  })
  .passthrough();

export const WhoAmISchema = z.object({});

export const GitLabCurrentUserSchema = z
  .object({
    id: z.coerce.string(),
    username: z.string(),
    name: z.string(),
    state: z.string(),
    avatar_url: z.string().nullable(),
    web_url: z.string(),
    created_at: z.string(),
    bio: z.string().nullable(),
    location: z.string().nullable(),
    public_email: z.string().nullable(),
    website_url: z.string().nullable(),
    organization: z.string().nullable(),
    job_title: z.string().nullable(),
    email: z.string().nullable(),
    last_sign_in_at: z.string().nullable(),
    confirmed_at: z.string().nullable(),
    last_activity_on: z.string().nullable(),
    is_admin: z.boolean().optional(),
    can_create_group: z.boolean().optional(),
    can_create_project: z.boolean().optional(),
    identities: z
      .array(
        z.object({
          provider: z.string(),
          extern_uid: z.string(),
        })
      )
      .optional(),
  })
  .passthrough();

// Group related schemas
export const CreateGroupSchema = z.object({
  name: z.string().describe("The name of the group"),
  path: z.string().describe("The path of the group"),
  description: z.string().optional().describe("The group's description"),
  visibility: z
    .enum(["private", "internal", "public"])
    .optional()
    .describe("The group's visibility level"),
  parent_id: z.coerce.number().optional().describe("The parent group ID for creating a subgroup"),
});

export const GitLabGroupSchema = z.object({
  id: z.coerce.string(),
  name: z.string(),
  path: z.string(),
  description: z.string().nullable(),
  visibility: z.string().optional(),
  share_with_group_lock: z.boolean().optional(),
  require_two_factor_authentication: z.boolean().optional(),
  two_factor_grace_period: z.number().optional(),
  project_creation_level: z.string().optional(),
  auto_devops_enabled: z.boolean().nullable().optional(),
  subgroup_creation_level: z.string().optional(),
  emails_disabled: z.boolean().nullable().optional(),
  mentions_disabled: z.boolean().nullable().optional(),
  lfs_enabled: z.boolean().nullable().optional(),
  avatar_url: z.string().nullable().optional(),
  web_url: z.string(),
  request_access_enabled: z.boolean().nullable().optional(),
  full_name: z.string(),
  full_path: z.string(),
  file_template_project_id: z.number().nullable().optional(),
  parent_id: z.coerce.string().nullable().optional(),
  created_at: z.string().optional(),
  statistics: z.any().optional(),
});

// Namespace related schemas

// Base schema for project-related operations
const ProjectParamsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or complete URL-encoded path to project"), // Changed from owner/repo to match GitLab API
});
export const GitLabNamespaceSchema = z.object({
  id: z.coerce.string(),
  name: z.string(),
  path: z.string(),
  kind: z.enum(["user", "group"]),
  full_path: z.string(),
  parent_id: z.coerce.string().nullable(),
  avatar_url: z.string().nullable(),
  web_url: z.string(),
  members_count_with_descendants: z.coerce.number().optional(),
  billable_members_count: z.coerce.number().optional(),
  max_seats_used: z.coerce.number().optional(),
  seats_in_use: z.coerce.number().optional(),
  plan: z.string().optional(),
  end_date: z.string().nullable().optional(),
  trial_ends_on: z.string().nullable().optional(),
  trial: z.coerce.boolean().optional(),
  root_repository_size: z.coerce.number().optional(),
  projects_count: z.coerce.number().optional(),
});

export const GitLabNamespaceExistsResponseSchema = z.object({
  exists: z.coerce.boolean(),
  suggests: z.array(z.string()).optional(),
});

// Repository related schemas
export const GitLabOwnerSchema = z.object({
  username: z.string(), // Changed from login to match GitLab API
  id: z.coerce.string(),
  avatar_url: z.string().nullable(),
  web_url: z.string(), // Changed from html_url to match GitLab API
  name: z.string(), // Added as GitLab includes full name
  state: z.string(), // Added as GitLab includes user state
});

export const GitLabRepositorySchema = z.object({
  id: z.coerce.string(),
  name: z.string(),
  path_with_namespace: z.string(),
  visibility: z.string().optional(),
  owner: GitLabOwnerSchema.optional(),
  web_url: z.string().optional(),
  description: z.string().nullable(),
  fork: z.coerce.boolean().optional(),
  ssh_url_to_repo: z.string().optional(),
  http_url_to_repo: z.string().optional(),
  created_at: z.string().optional(),
  last_activity_at: z.string().optional(),
  default_branch: z.string().nullable().optional(),
  namespace: z
    .object({
      id: z.coerce.string(),
      name: z.string(),
      path: z.string(),
      kind: z.string(),
      full_path: z.string(),
      avatar_url: z.string().nullable().optional(),
      web_url: z.string().optional(),
    })
    .optional(),
  readme_url: z.string().optional().nullable(),
  topics: z.array(z.string()).optional(),
  tag_list: z.array(z.string()).optional(), // deprecated but still present
  open_issues_count: z.coerce.number().optional(),
  archived: z.coerce.boolean().optional(),
  forks_count: z.coerce.number().optional(),
  star_count: z.coerce.number().optional(),
  permissions: z
    .object({
      project_access: z
        .object({
          access_level: z.coerce.number(),
          notification_level: z.coerce.number().nullable().optional(),
        })
        .optional()
        .nullable(),
      group_access: z
        .object({
          access_level: z.coerce.number(),
          notification_level: z.coerce.number().nullable().optional(),
        })
        .optional()
        .nullable(),
    })
    .optional(),
  container_registry_enabled: z.coerce.boolean().optional(),
  container_registry_access_level: z.string().optional(),
  issues_enabled: z.coerce.boolean().optional(),
  merge_requests_enabled: z.coerce.boolean().optional(),
  merge_requests_template: z.string().nullable().optional(),
  wiki_enabled: z.coerce.boolean().optional(),
  jobs_enabled: z.coerce.boolean().optional(),
  snippets_enabled: z.coerce.boolean().optional(),
  can_create_merge_request_in: z.coerce.boolean().optional(),
  resolve_outdated_diff_discussions: z.coerce.boolean().nullable().optional(),
  shared_runners_enabled: z.coerce.boolean().optional(),
  shared_with_groups: z
    .array(
      z.object({
        group_id: z.coerce.string(),
        group_name: z.string(),
        group_full_path: z.string(),
        group_access_level: z.coerce.number(),
      })
    )
    .optional(),
});

// Project schema (extended from repository schema)
export const GitLabProjectSchema = GitLabRepositorySchema;

// File content schemas
export const GitLabFileContentSchema = z.object({
  file_name: z.string().optional(),
  file_path: z.string(),
  size: z.coerce.number().optional(),
  encoding: z.string(),
  content: z.string(),
  content_sha256: z.string().optional(),
  ref: z.string().optional(),
  blob_id: z.string().optional(),
  commit_id: z.string().optional(),
  last_commit_id: z.string().optional(),
  execute_filemode: z.coerce.boolean().optional(),
});

export const GitLabDirectoryContentSchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.string(),
  mode: z.string(),
  id: z.string(), // Changed from sha to match GitLab API
  web_url: z.string(), // Changed from html_url to match GitLab API
});

export const GitLabContentSchema = z.union([
  GitLabFileContentSchema,
  z.array(GitLabDirectoryContentSchema),
]);

function refineCommitFileAction(
  data: {
    action?: "create" | "update" | "delete" | "move";
    content?: string;
    previous_path?: string;
  },
  ctx: z.RefinementCtx
): void {
  const action = data.action ?? "create";
  if ((action === "create" || action === "update") && data.content === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `content is required when action is '${action}'`,
      path: ["content"],
    });
  }
  if (action === "move" && (data.previous_path === undefined || data.previous_path.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "previous_path is required when action is 'move'",
      path: ["previous_path"],
    });
  }
}

// Operation schemas
export const FileOperationSchema = z
  .object({
    path: z.string(),
    content: z.string().optional(),
    action: z.enum(["create", "update", "delete", "move"]).optional(),
    encoding: z.enum(["text", "base64"]).optional(),
    previous_path: z.string().optional(),
  })
  .superRefine(refineCommitFileAction);

// Tree and commit schemas
export const GitLabTreeItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["tree", "blob", "commit"]),
  path: z.string(),
  mode: z.string(),
});

export const GetRepositoryTreeSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  path: z.string().optional().describe("Path inside the repository"),
  ref: z.string().optional().describe("Branch or tag. Defaults to the default branch."),
  recursive: coerceBooleanString.optional().describe("Recursive tree"),
  per_page: z.coerce.number().optional().describe("Items per page"),
  page: z.coerce
    .number()
    .int()
    .positive()
    .optional()
    .describe("Offset page number from 1 (items + next_page)"),
  page_token: z.string().optional().describe("Keyset token from the previous next_page_token"),
  pagination: z
    .string()
    .optional()
    .describe(
      "Use keyset for large trees (items + next_page_token). Omit both page and pagination for the legacy array (deprecated)."
    ),
});

export const GitLabTreeSchema = z.object({
  id: z.string(), // Changed from sha to match GitLab API
  tree: z.array(GitLabTreeItemSchema),
});

export const GitLabCommitSchema = z.object({
  id: z.string(), // Changed from sha to match GitLab API
  short_id: z.string(), // Added to match GitLab API
  title: z.string(), // Changed from message to match GitLab API
  author_name: z.string(),
  author_email: z.string(),
  authored_date: z.string(),
  committer_name: z.string(),
  committer_email: z.string(),
  committed_date: z.string(),
  created_at: z.string().optional(), // Add created_at field
  message: z.string().optional(), // Add full message field
  web_url: z.string(), // Changed from html_url to match GitLab API
  parent_ids: z.array(z.string()), // Changed from parents to match GitLab API
  stats: z
    .object({
      additions: z.coerce.number().optional().nullable(),
      deletions: z.coerce.number().optional().nullable(),
      total: z.coerce.number().optional().nullable(),
    })
    .optional(), // Only present when with_stats=true
  trailers: z.record(z.string(), z.string()).optional().default({}), // Git trailers, may be empty object
  extended_trailers: z.record(z.string(), z.array(z.string())).optional().default({}), // Extended trailers, may be empty object
});

export const GitLabCommitStatusSchema = z
  .object({
    id: z.coerce.number().optional(),
    sha: z.string(),
    ref: z.string().nullable().optional(),
    status: z.string(),
    name: z.string().optional(),
    context: z.string().optional(),
    target_url: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    coverage: z.coerce.number().nullable().optional(),
    allow_failure: z.coerce.boolean().optional(),
    created_at: z.string().optional(),
    started_at: z.string().nullable().optional(),
    finished_at: z.string().nullable().optional(),
    author: z
      .object({
        id: z.coerce.number().optional(),
        name: z.string().optional(),
        username: z.string().optional(),
        state: z.string().optional(),
        avatar_url: z.string().nullable().optional(),
        web_url: z.string().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

// Reference schema
export const GitLabReferenceSchema = z.object({
  name: z.string(), // Changed from ref to match GitLab API
  commit: z.object({
    id: z.string(), // Changed from sha to match GitLab API
    web_url: z.string(), // Changed from url to match GitLab API
  }),
});

// Milestones rest api output schemas
export const GitLabMilestonesSchema = z.object({
  id: z.coerce.string(),
  iid: z.coerce.string(),
  project_id: z.coerce.string(),
  title: z.string(),
  description: z.string().nullable(),
  due_date: z.string().nullable(),
  start_date: z.string().nullable(),
  state: z.string(),
  updated_at: z.string(),
  created_at: z.string(),
  expired: z.coerce.boolean(),
  web_url: z.string().optional(),
});

// Group milestones return group_id (not project_id)
export const GitLabGroupMilestonesSchema = GitLabMilestonesSchema.omit({
  project_id: true,
}).extend({
  group_id: z.coerce.string(),
});

// Milestones seen from a project: releases and include_ancestors listings mix
// the project's own milestones with those of its parent groups
export const GitLabProjectOrGroupMilestoneSchema = z.union([
  GitLabMilestonesSchema,
  GitLabGroupMilestonesSchema,
]);

// Input schemas for operations
export const CreateRepositoryOptionsSchema = z.object({
  name: z.string(),
  namespace_id: z.preprocess(
    val => (val === "" ? undefined : val),
    z.coerce.number().int().min(1).optional()
  ),
  description: z.string().optional(),
  visibility: z.enum(["private", "internal", "public"]).optional(), // Changed from private to match GitLab API
  initialize_with_readme: coerceBooleanString.optional(), // Changed from auto_init to match GitLab API
});

export const CreateIssueOptionsSchema = z.object({
  title: z.string(),
  description: z.string().optional(), // Changed from body to match GitLab API
  assignee_ids: z.array(z.coerce.number()).optional(), // Changed from assignees to match GitLab API
  milestone_id: z.coerce.string().optional(), // Changed from milestone to match GitLab API
  labels: z.array(z.string()).optional(),
  issue_type: z
    .enum(["issue", "incident", "test_case", "task"])
    .optional()
    .describe("The type of issue. One of issue, incident, test_case or task."),
  weight: z.coerce.number().optional().describe("Weight of the issue (0-9)"),
});

export const GitLabDiffSchema = z.object({
  old_path: z.string(),
  new_path: z.string(),
  a_mode: z.string(),
  b_mode: z.string(),
  diff: z.string(),
  new_file: z.coerce.boolean(),
  renamed_file: z.coerce.boolean(),
  deleted_file: z.coerce.boolean(),
  generated_file: z.coerce.boolean().optional(),
  too_large: z.coerce.boolean().optional(),
  collapsed: z.coerce.boolean().optional(),
});

// Response schemas for operations
export const GitLabCreateUpdateFileResponseSchema = z.object({
  file_path: z.string(),
  branch: z.string(),
  commit_id: z.string().optional(), // Optional since it's not always returned by the API
  content: GitLabFileContentSchema.optional(),
});

export const GitLabSearchResponseSchema = z.object({
  count: z.coerce.number().optional(),
  total_pages: z.coerce.number().optional(),
  next_page: z.coerce.number().optional(),
  current_page: z.coerce.number().optional(),
  items: z.array(GitLabRepositorySchema),
});

// Search blobs (code search) schemas
export const GitLabSearchBlobResultSchema = z.object({
  basename: z.string(),
  data: z.string(),
  path: z.string(),
  filename: z.string(),
  id: z.union([z.string(), z.null()]).optional(),
  ref: z.string(),
  startline: z.coerce.number(),
  project_id: z.coerce.string(),
});

const SearchBlobsBaseSchema = z.object({
  search: z
    .string()
    .describe(
      'Code search query string. On instances with exact code search (Zoekt), the query supports rich inline syntax: "class foo" (exact match), foo file:\\.js$ (file pattern), foo lang:ruby (language), sym:foo (symbol search), foo -bar (negation), case:yes (case-sensitive). When using Zoekt inline filters, prefer them over the separate filename/path/extension params which are for basic search.'
    ),
  filename: z.string().optional().describe("Filter by filename (supports * wildcard, e.g. '*.ts')"),
  path: z
    .string()
    .optional()
    .describe("Filter by file path (supports * wildcard, e.g. 'src/utils/*')"),
  extension: z
    .string()
    .optional()
    .describe("Filter by file extension without dot (e.g. 'py', 'ts')"),
});

export const SearchCodeSchema = SearchBlobsBaseSchema.merge(PaginationOptionsSchema);

export const SearchProjectCodeSchema = ProjectParamsSchema.extend({
  ...SearchBlobsBaseSchema.shape,
  ref: z.string().optional().describe("Branch or tag to search in (defaults to default branch)"),
}).merge(PaginationOptionsSchema);

export const SearchGroupCodeSchema = z
  .object({
    group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  })
  .extend({
    ...SearchBlobsBaseSchema.shape,
  })
  .merge(PaginationOptionsSchema);

// create branch schemas
export const CreateBranchOptionsSchema = z.object({
  name: z.string(), // Changed from ref to match GitLab API
  ref: z.string(), // The source branch/commit for the new branch
});

export const GitLabCompareResultSchema = z.object({
  // GitLab may return null commit for empty/no-op compare ranges
  commit: z
    .object({
      id: z.string().optional(),
      short_id: z.string().optional(),
      title: z.string().optional(),
      author_name: z.string().optional(),
      author_email: z.string().optional(),
      created_at: z.string().optional(),
    })
    .nullable()
    .optional(),
  commits: z.array(GitLabCommitSchema),
  diffs: z.array(GitLabDiffSchema),
  compare_timeout: z.coerce.boolean().optional(),
  compare_same_ref: z.coerce.boolean().optional(),
});

// Issue related schemas
export const GitLabLabelSchema = z.object({
  id: z.coerce.string(),
  name: z.string(),
  color: z.string(),
  text_color: z.string(),
  description: z.string().nullable(),
  description_html: z.string().nullable(),
  open_issues_count: z.coerce.number().optional(),
  closed_issues_count: z.coerce.number().optional(),
  open_merge_requests_count: z.coerce.number().optional(),
  subscribed: z.coerce.boolean().optional(),
  priority: z.coerce.number().nullable().optional(),
  is_project_label: z.coerce.boolean().optional(),
});

export const GitLabMilestoneSchema = z.object({
  id: z.coerce.string(),
  iid: z.coerce.string(), // Added to match GitLab API
  title: z.string(),
  description: z.string().nullable().default(""),
  state: z.string(),
  web_url: z.string(), // Changed from html_url to match GitLab API
});

// Time tracking totals of an issue or merge request, in seconds plus GitLab's
// human-readable form (null when the value is 0). Also the reply of the
// time_estimate, reset_time_estimate, and add_spent_time endpoints.
export const GitLabTimeStatsSchema = z.object({
  time_estimate: z.coerce.number(),
  total_time_spent: z.coerce.number(),
  human_time_estimate: z.string().nullable(),
  human_total_time_spent: z.string().nullable(),
});

export const GitLabIssueSchema = z.object({
  id: z.coerce.string(),
  iid: z.coerce.string(), // Added to match GitLab API
  project_id: z.coerce.string(), // Added to match GitLab API
  title: z.string(),
  description: z.string().nullable().default(""), // Changed from body to match GitLab API
  state: z.string(),
  author: GitLabUserSchema,
  assignees: z.array(GitLabUserSchema),
  labels: z.array(GitLabLabelSchema).or(z.array(z.string())), // Support both label objects and strings
  milestone: GitLabMilestoneSchema.nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  closed_at: z.string().nullable(),
  web_url: z.string(), // Changed from html_url to match GitLab API
  references: z
    .object({
      short: z.string(),
      relative: z.string(),
      full: z.string(),
    })
    .optional(),
  time_stats: GitLabTimeStatsSchema.optional(),
  confidential: z.coerce.boolean().optional(),
  due_date: z.string().nullable().optional(),
  discussion_locked: z.coerce.boolean().nullable().optional(),
  weight: z.coerce.number().nullable().optional(),
  issue_type: z.string().describe("the type of issue.").nullish(),
});

// NEW SCHEMA: For issue with link details (used in listing issue links)
export const GitLabIssueWithLinkDetailsSchema = GitLabIssueSchema.extend({
  issue_link_id: z.coerce.string(),
  link_type: z.enum(["relates_to", "blocks", "is_blocked_by"]),
  link_created_at: z.string(),
  link_updated_at: z.string(),
});

// Fork related schemas
export const GitLabForkParentSchema = z.object({
  name: z.string(),
  path_with_namespace: z.string(), // Changed from full_name to match GitLab API
  owner: z
    .object({
      username: z.string(), // Changed from login to match GitLab API
      id: z.coerce.string(),
      avatar_url: z.string().nullable(),
    })
    .optional(), // Made optional to handle cases where GitLab API doesn't include it
  web_url: z.string(), // Changed from html_url to match GitLab API
});

export const GitLabForkSchema = GitLabRepositorySchema.extend({
  forked_from_project: GitLabForkParentSchema.optional(), // Made optional to handle cases where GitLab API doesn't include it
});

// Merge Request related schemas (equivalent to Pull Request)
export const GitLabMergeRequestDiffRefSchema = z.object({
  base_sha: z.string(),
  head_sha: z.string(),
  start_sha: z.string(),
});

export const GitLabMergeRequestSchema = z.object({
  id: z.coerce.string(),
  iid: z.coerce.string(),
  project_id: z.coerce.string(),
  source_project_id: z.coerce.string().nullable().optional(),
  target_project_id: z.coerce.string().nullable().optional(),
  title: z.string(),
  description: z.string().nullable(),
  state: z.string(),
  merged: z.coerce.boolean().optional(),
  draft: z.coerce.boolean().optional(),
  author: GitLabUserSchema,
  assignees: z.array(GitLabUserSchema).optional(),
  reviewers: z.array(GitLabUserSchema).optional(),
  milestone: GitLabMilestoneSchema.nullable().optional(),
  source_branch: z.string(),
  target_branch: z.string(),
  diff_refs: GitLabMergeRequestDiffRefSchema.nullable().optional(),
  web_url: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  merged_at: z.string().nullable(),
  closed_at: z.string().nullable(),
  sha: z.string().optional().describe("SHA of the head commit in the source branch"),
  merge_commit_sha: z.string().nullable(),
  merge_user: GitLabUserSchema.nullable()
    .optional()
    .describe("User who performed the merge (GitLab API v4 field)"),
  merged_by: GitLabUserSchema.nullable()
    .optional()
    .describe("Deprecated alias for merge_user, kept for backwards compatibility"),
  detailed_merge_status: z.string().optional(),
  merge_status: z.string().optional(),
  merge_error: z.string().nullable().optional(),
  work_in_progress: z.coerce.boolean().optional(),
  blocking_discussions_resolved: z.coerce.boolean().optional(),
  should_remove_source_branch: z.coerce.boolean().nullable().optional(),
  force_remove_source_branch: z.coerce.boolean().nullable().optional(),
  allow_collaboration: z.coerce.boolean().optional(),
  allow_maintainer_to_push: z.coerce.boolean().optional(),
  changes_count: z.string().nullable().optional(),
  diverged_commits_count: z.coerce
    .number()
    .nullable()
    .optional()
    .describe("Number of commits the source branch is behind the target branch"),
  rebase_in_progress: z.coerce
    .boolean()
    .optional()
    .describe("Whether rebase is currently in progress for this merge request"),
  merge_when_pipeline_succeeds: z.coerce.boolean().optional(),
  squash: z.coerce.boolean().optional(),
  labels: z.array(GitLabLabelSchema).or(z.array(z.string())).optional(), // Support both label objects and strings
});

export const LineRangeSchema = z
  .object({
    start: z
      .object({
        line_code: z
          .string()
          .nullable()
          .optional()
          .describe(
            "CRITICAL: Line identifier in format '{file_path_sha1_hash}_{old_line_number}_{new_line_number}'. USUALLY REQUIRED for GitLab diff comments despite being optional in schema. Example: 'a1b2c3d4e5f6_10_15'. Get this from GitLab diff API response, never fabricate."
          ),
        type: z
          .enum(["new", "old", "expanded", "logic", "style"])
          .nullable()
          .optional()
          .describe(
            "Line type: 'old' = deleted/original line, 'new' = added/modified line, null = unchanged context. MUST match the line_code format and old_line/new_line values."
          ),
        old_line: z
          .number()
          .nullable()
          .optional()
          .describe(
            "Line number in original file (before changes). REQUIRED when type='old', NULL when type='new' (for purely added lines), can be present for context lines."
          ),
        new_line: z
          .number()
          .nullable()
          .optional()
          .describe(
            "Line number in modified file (after changes). REQUIRED when type='new', NULL when type='old' (for purely deleted lines), can be present for context lines."
          ),
      })
      .describe(
        "Start line position for multiline comment range. MUST specify either old_line OR new_line (or both for context), never neither."
      ),
    end: z
      .object({
        line_code: z
          .string()
          .nullable()
          .optional()
          .describe(
            "CRITICAL: Line identifier in format '{file_path_sha1_hash}_{old_line_number}_{new_line_number}'. USUALLY REQUIRED for GitLab diff comments despite being optional in schema. Example: 'a1b2c3d4e5f6_12_17'. Must be from same file as start.line_code."
          ),
        type: z
          .enum(["new", "old", "expanded", "logic", "style"])
          .nullable()
          .optional()
          .describe(
            "Line type: 'old' = deleted/original line, 'new' = added/modified line, null = unchanged context. SHOULD MATCH start.type for consistent ranges (don't mix old/new types)."
          ),
        old_line: z
          .number()
          .nullable()
          .optional()
          .describe(
            "Line number in original file (before changes). REQUIRED when type='old', NULL when type='new' (for purely added lines), can be present for context lines. MUST be >= start.old_line if both specified."
          ),
        new_line: z
          .number()
          .nullable()
          .optional()
          .describe(
            "Line number in modified file (after changes). REQUIRED when type='new', NULL when type='old' (for purely deleted lines), can be present for context lines. MUST be >= start.new_line if both specified."
          ),
      })
      .describe(
        "End line position for multiline comment range. MUST specify either old_line OR new_line (or both for context), never neither. Range must be valid (end >= start)."
      ),
  })
  .describe(
    "Line range for multiline comments on GitLab merge request diffs. VALIDATION RULES: 1) line_code is critical for GitLab API success, 2) start/end must have consistent types, 3) line numbers must form valid range, 4) get line_code from GitLab diff API, never generate manually."
  );

// Discussion related schemas
export const GitLabDiscussionNoteSchema = z
  .object({
    id: z.coerce.string(),
    type: z.enum(["DiscussionNote", "DiffNote", "Note"]).nullable().optional(), // Allow null type for regular notes
    body: z.string().optional(),
    attachment: z.any().nullable().optional(), // Can be string or object, handle appropriately
    author: GitLabUserSchema.optional(),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
    system: z.coerce.boolean().optional(),
    noteable_id: z.coerce.string().optional(),
    noteable_type: z.enum(["Issue", "MergeRequest", "Snippet", "Commit", "Epic"]).optional(),
    project_id: z.coerce.string().optional(),
    noteable_iid: z.coerce.string().nullable().optional(),
    resolvable: z.coerce.boolean().optional(),
    resolved: z.coerce.boolean().optional(),
    resolved_by: GitLabUserSchema.nullable().optional(),
    resolved_at: z.string().nullable().optional(),
    position: z
      .object({
        // Only present for DiffNote
        base_sha: z.string().nullable().optional(),
        start_sha: z.string().nullable().optional(),
        head_sha: z.string().nullable().optional(),
        old_path: z.string().nullable().optional().describe("File path before change"),
        new_path: z.string().nullable().optional().describe("File path after change"),
        position_type: z.enum(["text", "image", "file"]).nullable().optional(),
        new_line: z
          .number()
          .nullable()
          .optional()
          .describe(
            "Line number in the modified file (after changes). Used for added lines and context lines. Null for deleted lines."
          ),
        old_line: z
          .number()
          .nullable()
          .optional()
          .describe(
            "Line number in the original file (before changes). Used for deleted lines and context lines. Null for newly added lines."
          ),
        line_range: LineRangeSchema.nullable().optional(), // Accept any value for line_range including null
        width: z.coerce.number().nullable().optional(), // For image diff notes
        height: z.coerce.number().nullable().optional(), // For image diff notes
        x: z.coerce.number().nullable().optional(), // For image diff notes
        y: z.coerce.number().nullable().optional(), // For image diff notes
      })
      .passthrough() // Allow additional fields
      .optional(),
  })
  .passthrough(); // Allow additional fields that GitLab might return
export type GitLabDiscussionNote = z.infer<typeof GitLabDiscussionNoteSchema>;

// Reusable pagination schema for GitLab API responses.
// See https://docs.gitlab.com/api/rest/#pagination
export const GitLabPaginationSchema = z.object({
  x_next_page: z.coerce.number().nullable().optional(),
  x_page: z.coerce.number().optional(),
  x_per_page: z.coerce.number().optional(),
  x_prev_page: z.coerce.number().nullable().optional(),
  x_total: z.coerce.number().nullable().optional(),
  x_total_pages: z.coerce.number().nullable().optional(),
});
export type GitLabPagination = z.infer<typeof GitLabPaginationSchema>;

// Base paginated response schema that can be extended.
// See https://docs.gitlab.com/api/rest/#pagination
export const PaginatedResponseSchema = z.object({
  pagination: GitLabPaginationSchema.optional(),
});

export const GitLabDiscussionSchema = z.object({
  id: z.coerce.string(),
  individual_note: z.coerce.boolean(),
  notes: z.array(GitLabDiscussionNoteSchema),
});
export type GitLabDiscussion = z.infer<typeof GitLabDiscussionSchema>;

// Create a schema for paginated discussions response
export const PaginatedDiscussionsResponseSchema = z.object({
  items: z.array(GitLabDiscussionSchema),
  pagination: GitLabPaginationSchema,
});

// Export the paginated response type for discussions
export type PaginatedDiscussionsResponse = z.infer<typeof PaginatedDiscussionsResponseSchema>;

export const ListIssueDiscussionsSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    issue_iid: z.coerce.string().describe("The internal ID of the project issue"),
  })
  .merge(PaginationOptionsSchema);

// Input schema for listing merge request discussions
export const ListMergeRequestDiscussionsSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
}).merge(PaginationOptionsSchema);

export const GetMergeRequestNotesSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  sort: z.enum(["asc", "desc"]).optional().describe("The sort order of the notes"),
  order_by: z
    .enum(["created_at", "updated_at"])
    .optional()
    .describe("The field to sort the notes by"),
  per_page: z.coerce.number().optional().describe("Number of items per page"),
  page: z.coerce.number().optional().describe("Page number for pagination"),
});

export const GetMergeRequestNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  note_id: z.coerce.string().describe("The ID of a thread note"),
});

export const GetMergeRequestDiscussionSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  discussion_id: z.coerce.string().describe("The ID of a thread"),
});

// Input schema for updating merge request notes
export const UpdateMergeRequestNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  note_id: z.coerce.string().describe("The ID of a thread note"),
  body: z.string().describe("The content of the note or reply"),
});

// Input schema for adding a note to a merge request
export const CreateMergeRequestNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  body: z.string().describe("The content of the note or reply"),
});

// delete a merge request note
export const DeleteMergeRequestNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  note_id: z.coerce.string().describe("The ID of a thread note"),
});

export const DeleteMergeRequestDiscussionNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  discussion_id: z.coerce.string().describe("The ID of a thread"),
  note_id: z.coerce.string().describe("The ID of a thread note"),
});

// Input schema for updating a merge request discussion note
export const UpdateMergeRequestDiscussionNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  discussion_id: z.coerce.string().describe("The ID of a thread"),
  note_id: z.coerce.string().describe("The ID of a thread note"),
  body: z.string().optional().describe("The content of the note or reply"),
  resolved: coerceBooleanString.optional().describe("Resolve or unresolve the note"),
})
  .refine(data => data.body !== undefined || data.resolved !== undefined, {
    message: "At least one of 'body' or 'resolved' must be provided",
  })
  .refine(data => !(data.body !== undefined && data.resolved !== undefined), {
    message: "Only one of 'body' or 'resolved' can be provided, not both",
  });

// Input schema for adding a note to an existing merge request discussion
export const CreateMergeRequestDiscussionNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  discussion_id: z.coerce.string().describe("The ID of a thread"),
  body: z.string().describe("The content of the note or reply"),
  created_at: z.string().optional().describe("Date the note was created at (ISO 8601 format)"),
});

// Input schema for updating an issue discussion note
export const UpdateIssueNoteSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
  discussion_id: z.coerce.string().describe("The ID of a thread"),
  note_id: z.coerce.string().describe("The ID of a thread note"),
  body: z.string().optional().describe("The content of the note or reply"),
  resolved: coerceBooleanString.optional().describe("Resolve or unresolve the note"),
})
  .refine(data => data.body !== undefined || data.resolved !== undefined, {
    message: "At least one of 'body' or 'resolved' must be provided",
  })
  .refine(data => !(data.body !== undefined && data.resolved !== undefined), {
    message: "Only one of 'body' or 'resolved' can be provided, not both",
  });

// Input schema for adding a note to an issue (top-level comment or discussion reply)
export const CreateIssueNoteSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
  discussion_id: z.coerce
    .string()
    .optional()
    .describe(
      "The ID of a thread. If provided, replies to that thread; otherwise creates a top-level note"
    ),
  body: z.string().describe("The content of the note or reply"),
  created_at: z.string().optional().describe("Date the note was created at (ISO 8601 format)"),
});

// API Operation Parameter Schemas

export const CreateOrUpdateFileSchema = ProjectParamsSchema.extend({
  file_path: z.string().describe("Path where to create/update the file"),
  content: z.string().describe("Content of the file"),
  commit_message: z.string().describe("Commit message"),
  branch: z.string().describe("Branch to create/update the file in"),
  previous_path: z.string().optional().describe("Path of the file to move/rename"),
  last_commit_id: z.string().optional().describe("Last known file commit ID"),
  commit_id: z.string().optional().describe("Current file commit ID (for update operations)"),
  encoding: z
    .enum(["text", "base64"])
    .optional()
    .describe(
      "Content encoding. Use 'base64' for binary files (content must already be base64-encoded). When omitted, GITLAB_REPO_FILE_ENCODING applies."
    ),
});

export const UpdateFilePatchSchema = ProjectParamsSchema.extend({
  file_path: z.string().describe("Path of the existing file to patch"),
  branch: z.string().describe("Branch to read the file from and commit the change to"),
  commit_message: z.string().describe("Commit message"),
  patch_type: z.enum(["search_replace", "unified_diff"]).describe("Type of patch format to apply"),
  patch: z
    .string()
    .min(1)
    .max(50000)
    .describe(
      "The patch to apply to the file's current content. For search_replace: one or more <<<<<<< SEARCH / ======= / >>>>>>> REPLACE blocks, each SEARCH text matching the file exactly once"
    ),
  dry_run: coerceBooleanString.optional().describe("If true, return the diff without committing"),
  allow_multiple: coerceBooleanString
    .optional()
    .describe(
      "For search_replace: allow multiple matches to all be replaced (default: false — fail on duplicate)"
    ),
  last_commit_id: z
    .string()
    .optional()
    .describe(
      "Last known commit ID of the file. When omitted, the one read with the file is used, so the commit fails if the file changed in between"
    ),
});

export const SearchRepositoriesSchema = z
  .object({
    search: z.string().optional().describe("Search query"),
    query: z.string().optional().describe("Search query (alias for 'search')"),
  })
  .merge(PaginationOptionsSchema)
  .transform(data => {
    const search = data.search || data.query;
    if (!search) {
      throw new Error("Either 'search' or 'query' must be provided");
    }
    return { ...data, search, query: undefined };
  });

export const CreateRepositorySchema = z.object({
  name: z.string().describe("Repository name"),
  namespace_id: z
    .preprocess(val => (val === "" ? undefined : val), z.coerce.number().int().min(1).optional())
    .describe(
      "Group namespace ID to create the project in. Omit to use the current user's namespace."
    ),
  description: z.string().optional().describe("Repository description"),
  visibility: z
    .enum(["private", "internal", "public"])
    .optional()
    .describe("Repository visibility level"),
  initialize_with_readme: coerceBooleanString.optional().describe("Initialize with README.md"),
});

export const GetFileContentsSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path (optional; falls back to env)"),
    file_path: z
      .string()
      .optional()
      .describe(
        "Path to the file (not a directory). Takes precedence over 'path' when both are provided"
      ),
    path: z.string().optional().describe("Alias of file_path"),
    ref: z.string().optional().describe("Branch/tag/commit to get contents from"),
    offset: z.coerce
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Zero-based index of the first line to return (default: 0). When offset or limit is set, content of a utf8 file holds only those lines and the result adds offset, returned_lines and total_lines for paging. Omit both to get the whole file. base64 content is always returned whole. With response masking enabled, the whole file is masked before the range is cut, so line numbers count lines of the masked text."
      ),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(FILE_CONTENTS_MAX_LINES)
      .optional()
      .describe(
        `Maximum number of lines to return (default and maximum: ${FILE_CONTENTS_MAX_LINES}). See offset.`
      ),
  })
  .superRefine((data, ctx) => {
    const fp = data.file_path?.trim();
    const p = data.path?.trim();
    if (!fp && !p) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Either 'file_path' or 'path' must be provided",
        path: ["file_path"],
      });
    }
    const finalPath = fp && fp.length > 0 ? fp : (p ?? "");
    if (finalPath.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "file_path cannot be empty or whitespace",
        path: ["file_path"],
      });
    }
  })
  .transform(data => ({
    project_id: (data.project_id ?? "").trim() || undefined,
    file_path: ((data.file_path ?? "").trim() || (data.path ?? "").trim()).trim(),
    ref: (data.ref ?? "").trim() || undefined,
    offset: data.offset,
    limit: data.limit,
  }));

export const PushFilesSchema = ProjectParamsSchema.extend({
  branch: z.string().describe("Branch to push to"),
  files: z
    .array(
      z
        .object({
          file_path: z.string().describe("Path of the file in the repo"),
          content: z
            .string()
            .optional()
            .describe(
              "File content. Required for create and update. Omit for delete, or for a move that should keep the original content. Base64-encoded when encoding is 'base64'."
            ),
          action: z
            .enum(["create", "update", "delete", "move"])
            .optional()
            .describe("Commit action for this file. Defaults to 'create'."),
          encoding: z
            .enum(["text", "base64"])
            .optional()
            .describe(
              "Use 'base64' for binary files (content must already be base64-encoded). When omitted, GITLAB_REPO_FILE_ENCODING applies."
            ),
          previous_path: z
            .string()
            .optional()
            .describe("Previous path of the file. Required when action is 'move'."),
        })
        .superRefine(refineCommitFileAction)
    )
    .describe(
      "Array of files to push. Each entry defaults to action 'create'. Per-file fields: action (create/update/delete/move), encoding (text/base64; omitted uses GITLAB_REPO_FILE_ENCODING), previous_path (required for move). Content is required for create and update; omit content for delete, or for a move that should keep the original file. GITLAB_PERMISSION_MODE=modify rejects delete and move."
    ),
  commit_message: z.string().describe("Commit message"),
});

export const CreateIssueSchema = ProjectParamsSchema.extend({
  title: z.string().describe("Issue title"),
  description: z.string().optional().describe("Issue description"),
  assignee_ids: z.array(z.coerce.number()).optional().describe("Assignee user IDs"),
  labels: coerceStringArray.optional().describe("Label names"),
  milestone_id: z.coerce.string().optional().describe("Milestone ID"),
  issue_type: z
    .enum(["issue", "incident", "test_case", "task"])
    .optional()
    .default("issue")
    .describe("issue, incident, test_case, or task"),
  weight: z.coerce.number().optional().describe("Issue weight"),
});

export const GitLabTodoSchema = z.object({
  id: z.coerce.number(),
  project: z.unknown().optional(),
  author: z.unknown().optional(),
  action_name: z.string().optional(),
  target_type: z.string().optional(),
  target: z.unknown().optional(),
  target_url: z.string().optional(),
  body: z.string().optional(),
  state: z.string(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export const ListTodosSchema = z
  .object({
    action: z
      .enum([
        "assigned",
        "mentioned",
        "build_failed",
        "marked",
        "approval_required",
        "unmergeable",
        "directly_addressed",
        "merge_train_removed",
        "member_access_requested",
      ])
      .optional()
      .describe("Filter by to-do action"),
    author_id: z.coerce.number().optional().describe("Filter by author ID"),
    project_id: z.coerce.number().optional().describe("Filter by project ID"),
    group_id: z.coerce.number().optional().describe("Filter by group ID"),
    state: z.enum(["pending", "done"]).optional().describe("Filter by to-do state"),
    type: z
      .enum([
        "Issue",
        "MergeRequest",
        "Commit",
        "Epic",
        "DesignManagement::Design",
        "AlertManagement::Alert",
        "Project",
        "Namespace",
        "Vulnerability",
        "WikiPage::Meta",
      ])
      .optional()
      .describe("Filter by to-do target type"),
  })
  .merge(PaginationOptionsSchema);

export const MarkTodoDoneSchema = z.object({
  id: z.coerce.number().describe("The ID of the to-do item"),
});

export const MarkAllTodosDoneSchema = z.object({});

// Merge request dependencies (GitLab `blocks` API). The same accepted forms on every param.
const MergeRequestRefsSchema = (meaning: string) =>
  z
    .array(z.coerce.string())
    .optional()
    .describe(
      `${meaning}. Each: \`12\` or \`!12\` (IID in this project), \`group/project!12\`, or a merge request URL on this GitLab.`
    );

const MergeRequestOptionsSchema = {
  title: z.string().describe("Merge request title"),
  description: z.string().optional().describe("Merge request description"),
  source_branch: z.string().describe("Source branch"),
  target_branch: z.string().describe("Target branch"),
  target_project_id: z.coerce.string().optional().describe("Target project numeric ID"),
  assignee_ids: z.array(z.coerce.number()).optional().describe("Assignee user IDs"),
  reviewer_ids: z.array(z.coerce.number()).optional().describe("Reviewer user IDs"),
  labels: coerceStringArray.optional().describe("MR labels"),
  draft: coerceBooleanString.optional().describe("Create as draft"),
  allow_collaboration: coerceBooleanString.optional().describe("Allow eligible upstream members to push to the fork source branch"),
  remove_source_branch: coerceBooleanString
    .nullable()
    .optional()
    .describe("Remove source branch on merge"),
  squash: coerceBooleanString.nullable().optional().describe("Squash commits on merge"),
};
export const CreateMergeRequestOptionsSchema = z.object(MergeRequestOptionsSchema);
export const CreateMergeRequestSchema = ProjectParamsSchema.extend(MergeRequestOptionsSchema).extend({
  blocked_by: MergeRequestRefsSchema(
    "MRs that must merge before this one, added after it is created; failures in `dependency_errors`"
  ),
});

export const ForkRepositorySchema = ProjectParamsSchema.extend({
  namespace: z.string().optional().describe("Namespace to fork to (full path)"),
});

// Branch related schemas
export const CreateBranchSchema = ProjectParamsSchema.extend({
  branch: z.string().describe("Name for the new branch"),
  ref: z.string().optional().describe("Source branch/commit for new branch"),
});

export const GetBranchSchema = ProjectParamsSchema.extend({
  branch_name: z.string().describe("Name of the branch"),
});

export const ListBranchesSchema = ProjectParamsSchema.extend({
  search: z.string().optional().describe("Search term to filter branches by name"),
}).merge(PaginationOptionsSchema);

export const DeleteBranchSchema = ProjectParamsSchema.extend({
  branch_name: z.string().describe("Name of the branch to delete"),
});

// Protected Branches related schemas
export const ListProtectedBranchesSchema = ProjectParamsSchema.extend({
  search: z.string().optional().describe("Search term to filter protected branches by name"),
}).merge(PaginationOptionsSchema);

export const GetProtectedBranchSchema = ProjectParamsSchema.extend({
  branch_name: z.string().describe("Name of the protected branch"),
});

// String-aware boolean preprocessing: correctly handles "false" → false
const stringBoolean = z.preprocess(val => {
  if (typeof val === "string") {
    const lower = val.toLowerCase();
    if (lower === "false" || lower === "0") return false;
    if (lower === "true" || lower === "1") return true;
  }
  return val;
}, z.boolean().optional());

const protectedBranchAccessLevel = z.coerce
  .number()
  .int()
  .refine(level => [0, 30, 40, 60].includes(level), {
    message:
      "Access level must be one of 0 (No access), 30 (Developer), 40 (Maintainer), or 60 (Admin)",
  });

export const ProtectBranchSchema = z.preprocess(
  input => {
    if (typeof input !== "object" || input === null) {
      return input;
    }
    const args = { ...(input as Record<string, unknown>) };
    if (!args.branch_name && args.name) {
      args.branch_name = args.name;
    }
    return args;
  },
  ProjectParamsSchema.extend({
    branch_name: z.string().describe("Branch name or wildcard pattern to protect"),
    name: z
      .string()
      .optional()
      .describe("Deprecated alias for branch_name; prefer branch_name for consistency"),
    push_access_level: protectedBranchAccessLevel
      .optional()
      .describe(
        "Access level for pushing (0=No access, 30=Developer, 40=Maintainer, 60=Admin). GitLab default applies when omitted."
      ),
    merge_access_level: protectedBranchAccessLevel
      .optional()
      .describe(
        "Access level for merging (0=No access, 30=Developer, 40=Maintainer, 60=Admin). GitLab default applies when omitted."
      ),
    unprotect_access_level: protectedBranchAccessLevel
      .optional()
      .describe(
        "Access level for unprotecting (0=No access, 30=Developer, 40=Maintainer, 60=Admin). GitLab default applies when omitted."
      ),
    allow_force_push: stringBoolean.describe(
      "Allow force push to the protected branch. Default: false"
    ),
    code_owner_approval_required: stringBoolean.describe(
      "Require code owner approval before merging (PREMIUM). Default: false"
    ),
  })
);

// null → undefined, so entries copied from get_protected_branch (user_id: null, ...) still parse.
const optionalProtectedBranchRecordId = z.preprocess(
  val => (val == null ? undefined : val),
  z.coerce.number().int().positive().optional()
);

// One allowed_to_push / allowed_to_merge / allowed_to_unprotect entry for PATCH.
// Add: one of access_level, user_id, group_id, deploy_key_id (push only).
// Change an existing record: its id plus the new value. Remove: { id, _destroy: true }.
// member_role_id (Ultimate custom roles) is not supported: z.object drops it, so an entry
// with only member_role_id fails with "Set one of ...".
const protectedBranchAccessEntry = z.object({
  id: optionalProtectedBranchRecordId.describe(
    "ID of an existing access level record (from get_protected_branch). Required with _destroy; with a new value it changes that record in place."
  ),
  access_level: z
    .preprocess(val => (val == null ? undefined : val), protectedBranchAccessLevel.optional())
    .describe("Role access level (0=No access, 30=Developer, 40=Maintainer, 60=Admin)"),
  user_id: optionalProtectedBranchRecordId.describe("ID of a user to grant access"),
  group_id: optionalProtectedBranchRecordId.describe("ID of a group to grant access"),
  deploy_key_id: optionalProtectedBranchRecordId.describe(
    "ID of a deploy key to grant push access (allowed_to_push only)"
  ),
  _destroy: stringBoolean.describe("Set true with id to remove that access level record"),
});

const PROTECTED_BRANCH_ACCESS_FIELDS = [
  "allowed_to_push",
  "allowed_to_merge",
  "allowed_to_unprotect",
] as const;

export const UpdateProtectedBranchSchema = ProjectParamsSchema.extend({
  branch_name: z.string().describe("Name or wildcard pattern of the existing protected branch"),
  allow_force_push: stringBoolean.describe(
    "Allow users who can push to the branch to force push"
  ),
  code_owner_approval_required: stringBoolean.describe(
    "Require code owner approval before merging. GitLab documents this as Premium/Ultimate"
  ),
  allowed_to_push: z
    .array(protectedBranchAccessEntry)
    .optional()
    .describe(
      "Push access entries to add, change, or remove. GitLab documents access_level, user_id, and group_id entries as Premium/Ultimate, and deploy_key_id entries as Free from 18.10"
    ),
  allowed_to_merge: z
    .array(protectedBranchAccessEntry)
    .optional()
    .describe(
      "Merge access entries to add, change, or remove. GitLab documents access_level, user_id, and group_id entries as Premium/Ultimate"
    ),
  allowed_to_unprotect: z
    .array(protectedBranchAccessEntry)
    .optional()
    .describe(
      "Unprotect access entries to add, change, or remove; 0 is not allowed. GitLab documents access_level, user_id, and group_id entries as Premium/Ultimate"
    ),
})
  .refine(
    args =>
      args.allow_force_push !== undefined ||
      args.code_owner_approval_required !== undefined ||
      PROTECTED_BRANCH_ACCESS_FIELDS.some(field => (args[field]?.length ?? 0) > 0),
    { message: "Provide at least one protected branch setting to update" }
  )
  .superRefine((args, ctx) => {
    for (const field of PROTECTED_BRANCH_ACCESS_FIELDS) {
      args[field]?.forEach((entry, index) => {
        const path = [field, index];
        const targets = (["access_level", "user_id", "group_id", "deploy_key_id"] as const).filter(
          key => entry[key] !== undefined
        );
        if (entry._destroy === true && entry.id === undefined) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: "_destroy requires id" });
        }
        if (entry._destroy !== true && targets.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path,
            message:
              "Set one of access_level, user_id, group_id, deploy_key_id, or id with _destroy: true",
          });
        }
        if (targets.length > 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path,
            message: `Set only one of access_level, user_id, group_id, deploy_key_id (got ${targets.join(", ")})`,
          });
        }
        if (entry.deploy_key_id !== undefined && field !== "allowed_to_push") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path,
            message: "deploy_key_id is only valid in allowed_to_push",
          });
        }
        if (entry.access_level === 0 && field === "allowed_to_unprotect") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path,
            message: "access_level 0 (No access) is not valid for allowed_to_unprotect",
          });
        }
      });
    }
  });

export const UnprotectBranchSchema = ProjectParamsSchema.extend({
  branch_name: z.string().describe("Name of the protected branch to unprotect"),
});

// Update default branch schema
export const UpdateDefaultBranchSchema = ProjectParamsSchema.extend({
  default_branch: z.string().describe("The new default branch name for the project"),
});

export const GitLabProtectedBranchAccessLevelSchema = z.object({
  // member_role_id (Ultimate custom roles) is not kept, and update_protected_branch does not accept it.
  // Record id: update_protected_branch takes it to change or remove this entry
  id: z.number().optional(),
  access_level: z.number().nullable().optional(),
  access_level_description: z.string().optional(),
  deploy_key_id: z.number().nullable().optional(),
  // GitLab returns null for role-based access levels (not user-/group-specific)
  user_id: z.number().nullable().optional(),
  group_id: z.number().nullable().optional(),
});

export const GitLabProtectedBranchSchema = z.object({
  id: z.number().optional(),
  name: z.string(),
  push_access_levels: z.array(GitLabProtectedBranchAccessLevelSchema).optional(),
  merge_access_levels: z.array(GitLabProtectedBranchAccessLevelSchema).optional(),
  unprotect_access_levels: z.array(GitLabProtectedBranchAccessLevelSchema).optional(),
  allow_force_push: z.boolean().optional(),
  code_owner_approval_required: z.boolean().optional(),
});

export const GitLabBranchSchema = z.object({
  name: z.string(),
  commit: z.object({
    id: z.string(),
    short_id: z.string(),
    title: z.string(),
    author_name: z.string(),
    author_email: z.string(),
    authored_date: z.string(),
    committer_name: z.string(),
    committer_email: z.string(),
    committed_date: z.string(),
    web_url: z.string(),
  }),
  merged: z.boolean(),
  protected: z.boolean(),
  developers_can_push: z.boolean(),
  developers_can_merge: z.boolean(),
  can_push: z.boolean(),
  default: z.boolean(),
  web_url: z.string().optional(),
});

const excludedFilePatternsSchema = z
  .array(z.string().max(EXCLUDED_FILE_PATTERN_MAX_LENGTH))
  .max(EXCLUDED_FILE_PATTERN_MAX_COUNT);

const EXCLUDED_DIFF_PATTERNS_DESCRIPTION =
  'Array of regex patterns to exclude files from the diff results. Each pattern is an RE2 regular expression that matches file paths to ignore. RE2 runs in linear time but does not support lookahead, lookbehind, or backreferences. At most 50 patterns of at most 200 characters each. Examples: ["^vendor/", "^test/mocks/", "\\.spec\\.ts$", "package-lock\\.json"]';

export const GetBranchDiffsSchema = ProjectParamsSchema.extend({
  from: z.string().describe("The base branch or commit SHA to compare from"),
  to: z.string().describe("The target branch or commit SHA to compare to"),
  straight: coerceBooleanString
    .optional()
    .describe("Comparison method: false for '...' (default), true for '--'"),
  excluded_file_patterns: excludedFilePatternsSchema
    .optional()
    .describe(EXCLUDED_DIFF_PATTERNS_DESCRIPTION),
});

const flexibleBooleanOptional = z.preprocess(val => {
  if (typeof val !== "string") return val;
  const normalized = val.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  return val;
}, z.boolean().optional());

const MergeRequestParamsSchema = ProjectParamsSchema.extend({
  project_id: z
    .preprocess(
      value => (value === undefined || value === null ? value : String(value)),
      z
        .string({
          error: "project_id is required",
        })
        .refine(value => value === "" || value.trim().length > 0, "project_id is required")
        .transform(value => (value === "" ? value : value.trim()))
    )
    .describe("Project ID or URL-encoded path"),
  merge_request_iid: z.coerce.string().optional().describe("Merge request IID"),
  source_branch: z.string().optional().describe("Source branch name"),
});

export const GetMergeRequestSchema = MergeRequestParamsSchema.extend({
  include_summaries: flexibleBooleanOptional.describe(
    "If true, include deployment, commit, and approval summaries (extra API calls). Default false."
  ),
  include_dependencies: flexibleBooleanOptional.describe(
    "If true, add `blocked_by` (MRs that must merge first) and `blocking` (MRs waiting on this one); 2 extra API calls. Default false."
  ),
});

export const UpdateMergeRequestSchema = MergeRequestParamsSchema.extend({
  title: z.string().optional().describe("MR title"),
  description: z.string().optional().describe("MR description"),
  target_branch: z.string().optional().describe("Target branch"),
  assignee_ids: z.array(z.coerce.number()).optional().describe("Assignee user IDs"),
  reviewer_ids: z.array(z.coerce.number()).optional().describe("Reviewer user IDs"),
  labels: coerceStringArray.optional().describe("MR labels"),
  state_event: z.enum(["close", "reopen"]).optional().describe("close or reopen"),
  remove_source_branch: coerceBooleanString.optional().describe("Remove source branch on merge"),
  squash: coerceBooleanString.optional().describe("Squash commits on merge"),
  draft: coerceBooleanString.optional().describe("Draft / WIP"),
  milestone_id: z
    .preprocess(val => (val === null ? undefined : val), z.coerce.string().optional())
    .describe("Milestone ID. 0 unassigns. Null is omitted."),
  add_blocked_by: MergeRequestRefsSchema(
    "MRs that must merge before this one; failures in `dependency_errors`. Remove with delete_merge_request_block"
  ),
});

export const DeleteMergeRequestBlockSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("IID of the blocked merge request"),
  block_id: z.coerce
    .string()
    .describe("`blocked_by[].block_id` from get_merge_request with include_dependencies=true"),
});

export const MergeMergeRequestSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().optional().describe("The IID of a merge request"),
  sha: z
    .string()
    .optional()
    .describe(
      "SHA of the source-branch HEAD from get_merge_request (`sha` or `diff_refs.head_sha`). If provided, GitLab merges only when HEAD still matches. GitLab 19.2+ groups may require this (Require a commit SHA on the merge requests API)."
    ),
  auto_merge: coerceBooleanStringDefault(false)
    .describe("If true, the merge request merges when the pipeline succeeds."),
  merge_commit_message: z.string().optional().describe("Custom merge commit message"),
  merge_when_pipeline_succeeds: coerceBooleanStringDefault(false)
    .describe(
      "If true, the merge request merges when the pipeline succeeds. Deprecated in GitLab 17.11. Use `auto_merge` instead."
    ),
  should_remove_source_branch: coerceBooleanStringDefault(false)
    .describe("Remove source branch after merge"),
  squash_commit_message: z.string().optional().describe("Custom squash commit message"),
  squash: coerceBooleanStringDefault(false)
    .describe("Squash commits into a single commit when merging"),
});

// Merge Request Approval schemas
export const ApproveMergeRequestSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of the merge request to approve"),
  sha: z
    .string()
    .optional()
    .describe(
      "The HEAD of the merge request. Optional, but used to ensure the merge request hasn't changed since you last reviewed it"
    ),
  approval_password: z
    .string()
    .optional()
    .describe(
      "Current user's password. Required if 'Require user re-authentication to approve' is enabled in the project settings"
    ),
});

export const UnapproveMergeRequestSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of the merge request to unapprove"),
});

export const RebaseMergeRequestSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of the merge request to rebase"),
  skip_ci: coerceBooleanString
    .optional()
    .describe("If true, GitLab does not create a CI pipeline for the rebased source branch"),
  wait: coerceBooleanString
    .optional()
    .default(true)
    .describe(
      "If true, poll the merge request until the rebase ends or timeout_seconds passes. If false, return GitLab's enqueue response at once."
    ),
  timeout_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(600)
    .optional()
    .describe("Maximum seconds to wait for the rebase to end"),
  poll_interval_seconds: z.coerce
    .number()
    .int()
    .min(1)
    .max(30)
    .optional()
    .describe("Seconds between status polls while waiting for the rebase"),
});

// Merge Request Approval State response schema
export const GitLabApprovalUserSchema = z.object({
  id: z.coerce.string(),
  username: z.string(),
  name: z.string(),
  state: z.string(),
  avatar_url: z.string().nullable().optional(),
  web_url: z.string(),
});

export const GitLabApprovalRuleSchema = z.object({
  id: z.coerce.string(),
  name: z.string(),
  rule_type: z.string(),
  eligible_approvers: z.array(GitLabApprovalUserSchema).optional(),
  approvals_required: z.coerce.number(),
  users: z.array(GitLabApprovalUserSchema).optional(),
  groups: z
    .array(
      z.object({
        id: z.coerce.string(),
        name: z.string(),
        path: z.string(),
        full_path: z.string(),
        avatar_url: z.string().nullable().optional(),
        web_url: z.string(),
      })
    )
    .optional(),
  contains_hidden_groups: z.coerce.boolean().optional(),
  approved_by: z.array(GitLabApprovalUserSchema).optional(),
  source_rule: z
    .object({
      id: z.coerce.string().optional(),
      name: z.string().optional(),
      rule_type: z.string().optional(),
    })
    .nullable()
    .optional(),
  approved: z.coerce.boolean().optional(),
});

export const GitLabMergeRequestApprovalsResponseSchema = z.object({
  approved: z.coerce.boolean().optional(),
  user_has_approved: z.coerce.boolean().optional(),
  user_can_approve: z.coerce.boolean().optional(),
  approved_by: z
    .array(
      z.object({
        user: GitLabApprovalUserSchema,
      })
    )
    .optional(),
});

export const GitLabMergeRequestApprovalStateSchema = z.object({
  approval_rules_overwritten: z.coerce.boolean().optional(),
  rules: z.array(GitLabApprovalRuleSchema).optional(),
  approved: z.coerce.boolean().optional(),
  user_has_approved: z.coerce.boolean().optional(),
  user_can_approve: z.coerce.boolean().optional(),
  approved_by: z.array(GitLabApprovalUserSchema).optional(),
  approved_by_usernames: z.array(z.string()).optional(),
  source_endpoint: z.enum(["approval_state", "approvals"]).optional(),
});

export const GetMergeRequestApprovalStateSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of the merge request"),
});

export const GetMergeRequestConflictsSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of the merge request"),
});

export const ListMergeRequestPipelinesSchema = ProjectParamsSchema.extend({
  merge_request_iid: z
    .preprocess(
      value => (value === undefined || value === null ? value : String(value)),
      z
        .string({
          error: "merge_request_iid is required",
        })
        .refine(value => value.trim().length > 0, "merge_request_iid is required")
        .transform(value => value.trim())
    )
    .describe("The internal ID of the merge request"),
}).merge(PaginationOptionsSchema);

export const GetMergeRequestDiffsSchema = MergeRequestParamsSchema.extend({
  view: z.enum(["inline", "parallel"]).optional().describe("Diff view type"),
  excluded_file_patterns: excludedFilePatternsSchema
    .optional()
    .describe(EXCLUDED_DIFF_PATTERNS_DESCRIPTION),
});

export const ListMergeRequestDiffsSchema = MergeRequestParamsSchema.extend({
  page: z.coerce.number().optional().describe("Page number for pagination (default: 1)"),
  per_page: z.coerce
    .number()
    .optional()
    .describe("Number of items per page (max: 100, default: 20)"),
  unidiff: coerceBooleanString
    .optional()
    .describe(
      "Present diffs in the unified diff format. Default is false. Introduced in GitLab 16.5."
    ),
});

export const ListMergeRequestChangedFilesSchema = MergeRequestParamsSchema.extend({
  excluded_file_patterns: excludedFilePatternsSchema
    .optional()
    .describe(
      'Array of regex patterns to exclude files. Each pattern is an RE2 regular expression (linear time; no lookahead, lookbehind, or backreferences). At most 50 patterns of at most 200 characters each. Examples: ["^vendor/", "\\.pb\\.go$"]'
    ),
});

export const GetMergeRequestFileDiffSchema = MergeRequestParamsSchema.extend({
  file_paths: z
    .array(z.string())
    .describe(
      "List of file paths to retrieve diffs for (e.g. ['src/api/users.ts', 'src/repo/user.go']). " +
        "Call list_merge_request_changed_files first to get the full list of changed paths."
    ),
  unidiff: coerceBooleanString
    .optional()
    .describe("Present diff in the unified diff format. Default is false."),
});

// Merge Request Versions API operation schemas
export const ListMergeRequestVersionsSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The internal ID of the merge request"),
});

export const GetMergeRequestVersionSchema = ListMergeRequestVersionsSchema.extend({
  version_id: z.coerce.string().describe("The ID of the merge request diff version"),
  unidiff: coerceBooleanString
    .optional()
    .describe(
      "Present diffs in the unified diff format. Default is false. Introduced in GitLab 16.5."
    ),
});

export const CreateNoteSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or namespace/project_path"),
  noteable_type: z
    .enum(["issue", "merge_request"])
    .describe("Type of noteable (issue or merge_request)"),
  noteable_iid: z.coerce.string().describe("IID of the issue or merge request"),
  body: z.string().describe("Note content"),
});

// Time tracking (#1035): set_time_estimate and add_spent_time target an issue or a
// merge request the same way create_note does.
const timeTrackingTarget = {
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  noteable_type: z
    .enum(["issue", "merge_request"])
    .describe("Type of the target: issue or merge_request"),
  noteable_iid: z.coerce.string().describe("IID of the issue or merge request"),
};

// GitLab parses the format itself (3h30m, 1h 30m, 1.5h, 2 weeks, ...) and answers a
// bad duration with HTTP 400, so only an empty value is rejected here.
const timeTrackingDuration = z.string().trim().min(1, "duration must not be empty");

export const SET_TIME_ESTIMATE_MISSING_MESSAGE =
  "Provide 'duration', or set 'reset' to true to remove the estimate";
export const SET_TIME_ESTIMATE_CONFLICT_MESSAGE =
  "Pass either 'duration' or 'reset: true', not both";

export const SetTimeEstimateSchema = z
  .object({
    ...timeTrackingTarget,
    duration: timeTrackingDuration
      .optional()
      .describe(
        "New estimate in GitLab's time format, e.g. 3h30m, 1h 30m, 1.5h, 1w 2d. Units: mo, w, d, h, m, s. With GitLab's default settings 1d = 8h, 1w = 5d, 1mo = 4w. A number without a unit is read as hours. Replaces the current estimate. Omit when reset is true."
      ),
    reset: coerceBooleanString
      .optional()
      .describe("If true, remove the estimate (set it to 0) instead of setting a duration"),
  })
  .refine(data => !(data.reset === true && data.duration !== undefined), {
    message: SET_TIME_ESTIMATE_CONFLICT_MESSAGE,
  })
  .refine(data => data.reset === true || data.duration !== undefined, {
    message: SET_TIME_ESTIMATE_MISSING_MESSAGE,
  });

export const AddSpentTimeSchema = z.object({
  ...timeTrackingTarget,
  duration: timeTrackingDuration.describe(
    "Time to add in GitLab's time format, e.g. 1h, 30m, 1h 30m, 1d. Units: mo, w, d, h, m, s. With GitLab's default settings 1d = 8h, 1w = 5d, 1mo = 4w. A number without a unit is read as hours. A negative duration such as -30m subtracts time; GitLab rejects a result below zero."
  ),
  summary: z.string().optional().describe("Optional summary for the time log entry"),
});

// Issues API operation schemas
export const ListIssuesSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Omit to list issues across accessible projects."),
    assignee_id: z.coerce
      .string()
      .optional()
      .describe("User ID, none, or any. Mutually exclusive with assignee_username."),
    assignee_username: z
      .array(z.string())
      .optional()
      .describe("Username. Mutually exclusive with assignee_id."),
    author_id: z.coerce
      .string()
      .optional()
      .describe("Author user ID. Mutually exclusive with author_username."),
    author_username: z
      .string()
      .optional()
      .describe("Author username. Mutually exclusive with author_id."),
    confidential: coerceBooleanString.optional().describe("Confidential or public"),
    created_after: z.string().optional().describe("Created after"),
    created_before: z.string().optional().describe("Created before"),
    due_date: z.string().optional().describe("Due date"),
    labels: coerceStringArray.optional().describe("Label names"),
    milestone: z
      .string()
      .optional()
      .describe(
        "Exact milestone title, not an ID; None for no milestone, Any for any milestone. For a milestone ID, use get_milestone_issue or get_group_milestone_issue (milestones toolset); the group tool omits subgroup issues."
      ),

    issue_type: z
      .enum(["issue", "incident", "test_case", "task"])
      .optional()
      .describe("issue, incident, test_case, or task"),
    iteration_id: z.coerce
      .string()
      .optional()
      .describe("Iteration ID, none (no iteration), or any (has an iteration)."),
    scope: z
      .enum(["created_by_me", "assigned_to_me", "all"])
      .optional()
      .describe("Issue scope"),
    search: z.string().optional().describe("Search terms"),
    state: z.enum(["opened", "closed", "all"]).optional().describe("Issue state"),
    updated_after: z.string().optional().describe("Updated after"),
    updated_before: z.string().optional().describe("Updated before"),
    with_labels_details: coerceBooleanString.optional().describe("Include label details"),
    order_by: z
      .enum([
        "created_at",
        "updated_at",
        "priority",
        "due_date",
        "relative_position",
        "label_priority",
        "milestone_due",
        "popularity",
        "title",
        "weight",
      ])
      .optional()
      .describe("Order field (default created_at); relative_position = manual board order"),
    sort: z.enum(["asc", "desc"]).optional().describe("Sort direction (default desc)"),
  })
  .merge(PaginationOptionsSchema);

// Merge Requests API operation schemas
export const ListMergeRequestsSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Omit to list the user's accessible MRs."),
    assignee_id: z.coerce
      .string()
      .optional()
      .describe("User ID, none, or any. Mutually exclusive with assignee_username."),
    assignee_username: z
      .string()
      .optional()
      .describe("Username. Mutually exclusive with assignee_id."),
    author_id: z.coerce
      .string()
      .optional()
      .describe("Author user ID. Mutually exclusive with author_username."),
    author_username: z
      .string()
      .optional()
      .describe("Author username. Mutually exclusive with author_id."),
    reviewer_id: z.coerce
      .string()
      .optional()
      .describe("Reviewer user ID, none, or any. Mutually exclusive with reviewer_username."),
    reviewer_username: z
      .string()
      .optional()
      .describe("Reviewer username. Mutually exclusive with reviewer_id."),
    approved_by_usernames: coerceStringArray.optional().describe("Approved by these usernames"),
    created_after: z.string().optional().describe("Created after"),
    created_before: z.string().optional().describe("Created before"),
    updated_after: z.string().optional().describe("Updated after"),
    updated_before: z.string().optional().describe("Updated before"),
    labels: coerceStringArray.optional().describe("Label names"),
    milestone: z.string().optional().describe("Milestone title"),
    scope: z
      .enum(["created_by_me", "assigned_to_me", "all"])
      .optional()
      .describe("MR scope"),
    search: z.string().optional().describe("Search terms"),
    state: z
      .enum(["opened", "closed", "locked", "merged", "all"])
      .optional()
      .describe("MR state"),
    order_by: z
      .enum([
        "created_at",
        "updated_at",
        "priority",
        "label_priority",
        "milestone_due",
        "popularity",
      ])
      .optional()
      .describe("Sort field"),
    sort: z.enum(["asc", "desc"]).optional().describe("asc or desc"),
    target_branch: z.string().optional().describe("Target branch"),
    source_branch: z.string().optional().describe("Source branch"),
    wip: z.enum(["yes", "no"]).optional().describe("WIP filter"),
    with_labels_details: coerceBooleanString.optional().describe("Include label details"),
  })
  .merge(PaginationOptionsSchema);

export const ListGroupMergeRequestsSchema = ListMergeRequestsSchema.omit({
  project_id: true,
}).extend({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  non_archived: coerceBooleanString
    .optional()
    .describe("Return merge requests from non-archived projects only. Defaults to true."),
  source_project_id: z.coerce
    .string()
    .optional()
    .describe("Return merge requests with the given source project ID"),
});

export const GetIssueSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("Issue IID"),
  full_response: flexibleBooleanOptional.describe(
    "If true, include the complete milestone (including description). Default is slim (id, iid, title, state, web_url)."
  ),
});

export const UpdateIssueSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("Issue IID"),
  title: z.string().optional().describe("Issue title"),
  description: z.string().optional().describe("Issue description"),
  assignee_ids: z.array(z.coerce.number()).optional().describe("Assignee user IDs"),
  confidential: coerceBooleanString.optional().describe("Confidential"),
  discussion_locked: coerceBooleanString.optional().describe("Lock discussions"),
  due_date: z.string().optional().describe("Due date (YYYY-MM-DD)"),
  labels: coerceStringArray.optional().describe("Label names"),
  milestone_id: z.coerce.string().optional().describe("Milestone ID"),
  state_event: z.enum(["close", "reopen"]).optional().describe("close or reopen"),
  weight: z.coerce.number().optional().describe("Issue weight"),
  issue_type: z
    .preprocess(
      val => (typeof val === "string" ? val.toLowerCase() : val),
      z.enum(["issue", "incident", "test_case", "task"]).optional()
    )
    .describe("issue, incident, test_case, or task"),
  full_response: flexibleBooleanOptional.describe(
    "If true, return the complete updated issue. Default is slim (iid, title, state, web_url, updated_at)."
  ),
});

export const DeleteIssueSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("The internal ID of the project issue"),
});

export const ReorderIssueSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    issue_iid: z.coerce.string().describe("The internal ID of the project issue"),
    move_after_id: z.coerce
      .number()
      .int()
      .optional()
      .describe(
        "Global issue id (the `id` field, not the project-scoped `iid`) of the issue that should come after this one"
      ),
    move_before_id: z.coerce
      .number()
      .int()
      .optional()
      .describe(
        "Global issue id (the `id` field, not the project-scoped `iid`) of the issue that should come before this one"
      ),
  })
  .refine(data => data.move_after_id !== undefined || data.move_before_id !== undefined, {
    message: "At least one of 'move_after_id' or 'move_before_id' must be provided",
  });

export const UpdateIssueDescriptionPatchSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("The internal ID of the project issue"),
  patch_type: z.enum(["search_replace", "unified_diff"]).describe("Type of patch format to apply"),
  patch: z
    .string()
    .min(1)
    .max(50000)
    .describe("The patch content to apply to the issue description"),
  dry_run: coerceBooleanString
    .optional()
    .describe("If true, preview changes without updating the issue"),
  create_note: coerceBooleanString
    .optional()
    .describe("If true, add a note summarizing the change after update"),
  allow_multiple: coerceBooleanString
    .optional()
    .describe(
      "For search_replace: allow multiple matches to all be replaced (default: false — fail on duplicate)"
    ),
});

// Issue links related schemas
export const GitLabIssueLinkSchema = z.object({
  source_issue: GitLabIssueSchema,
  target_issue: GitLabIssueSchema,
  link_type: z.enum(["relates_to", "blocks", "is_blocked_by"]),
});

export const ListIssueLinksSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("The internal ID of a project's issue"),
});

export const GetIssueLinkSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("The internal ID of a project's issue"),
  issue_link_id: z.coerce.string().describe("ID of an issue relationship"),
});

export const CreateIssueLinkSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("The internal ID of a project's issue"),
  target_project_id: z.coerce.string().describe("The ID or URL-encoded path of a target project"),
  target_issue_iid: z.coerce.string().describe("The internal ID of a target project's issue"),
  link_type: z
    .enum(["relates_to", "blocks", "is_blocked_by"])
    .optional()
    .describe("The type of the relation, defaults to relates_to"),
});

export const DeleteIssueLinkSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  issue_iid: z.coerce.string().describe("The internal ID of a project's issue"),
  issue_link_id: z.coerce.string().describe("The ID of an issue relationship"),
});

// Namespace API operation schemas
export const ListNamespacesSchema = z
  .object({
    search: z.string().optional().describe("Search term for namespaces"),
    owned: coerceBooleanString.optional().describe("Filter for namespaces owned by current user"),
  })
  .merge(PaginationOptionsSchema);

export const GetNamespaceSchema = z.object({
  namespace_id: z.coerce.string().describe("Namespace ID or full path"),
});

export const VerifyNamespaceSchema = z.object({
  path: z.string().describe("Namespace path to verify"),
  parent_id: z
    .preprocess(val => (val === "" ? undefined : val), z.number().int().optional())
    .describe(
      "Parent namespace ID; required to correctly resolve paths in nested namespaces where the same path may exist under different parents"
    ),
});

// Project API operation schemas
export const GetProjectSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  license: coerceBooleanString.optional().describe("Include project license data"),
  statistics: coerceBooleanString.optional().describe("Include project statistics"),
  with_custom_attributes: coerceBooleanString.optional().describe("Include custom attributes"),
});

const ProjectFeatureAccessLevelSchema = z
  .enum(["disabled", "private", "enabled"])
  .describe("Project feature access level");

const ProjectPagesAccessLevelSchema = z
  .enum(["disabled", "private", "enabled", "public"])
  .describe("Project pages access level. Unlike other features, pages can be set to 'public'");

export const UpdateProjectSchema = ProjectParamsSchema.extend({
  name: z.string().optional().describe("Project display name"),
  path: z.string().optional().describe("Project path/slug"),
  description: z.string().optional().describe("Project description"),
  default_branch: z.string().optional().describe("Default branch name"),
  visibility: z.enum(["private", "internal", "public"]).optional().describe("Project visibility"),
  topics: z.array(z.string()).optional().describe("Project topics"),
  request_access_enabled: coerceBooleanString.optional().describe("Allow users to request access"),
  remove_source_branch_after_merge: coerceBooleanString
    .optional()
    .describe("Remove source branches after merge by default"),
  only_allow_merge_if_pipeline_succeeds: coerceBooleanString
    .optional()
    .describe("Require successful pipeline before merge"),
  only_allow_merge_if_all_discussions_are_resolved: coerceBooleanString
    .optional()
    .describe("Require all discussions to be resolved before merge"),
  squash_option: z
    .enum(["never", "always", "default_on", "default_off"])
    .optional()
    .describe("Squash commits setting"),
  merge_method: z.enum(["merge", "rebase_merge", "ff"]).optional().describe("Merge method"),
  issues_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "Issues feature visibility"
  ),
  merge_requests_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "Merge requests feature visibility"
  ),
  builds_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "CI/CD pipelines feature visibility"
  ),
  wiki_access_level: ProjectFeatureAccessLevelSchema.optional().describe("Wiki feature visibility"),
  snippets_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "Snippets feature visibility"
  ),
  container_registry_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "Container registry feature visibility"
  ),
  environments_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "Environments feature visibility"
  ),
  forking_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "Forking feature visibility"
  ),
  package_registry_access_level: ProjectFeatureAccessLevelSchema.optional().describe(
    "Package registry feature visibility"
  ),
  pages_access_level: ProjectPagesAccessLevelSchema.optional().describe("Pages feature visibility"),
}).refine(
  args =>
    Object.keys(args).some(
      key => key !== "project_id" && (args as Record<string, unknown>)[key] !== undefined
    ),
  {
    message: "Provide at least one project setting to update",
  }
);

export const ListProjectsSchema = z
  .object({
    search: z.string().optional().describe("Search term"),
    search_namespaces: coerceBooleanString
      .optional()
      .describe("Set true when search is a full path"),
    owned: coerceBooleanString.optional().describe("Owned by current user"),
    membership: coerceBooleanString.optional().describe("Current user is a member"),
    simple: coerceBooleanString.optional().describe("Limited fields only"),
    archived: coerceBooleanString.optional().describe("Archived projects"),
    visibility: z
      .enum(["public", "internal", "private"])
      .optional()
      .describe("public, internal, or private"),
    order_by: z
      .enum(["id", "name", "path", "created_at", "updated_at", "last_activity_at"])
      .optional()
      .describe("Sort field"),
    sort: z.enum(["asc", "desc"]).optional().describe("asc or desc"),
    with_issues_enabled: coerceBooleanString.optional().describe("Issues enabled"),
    with_merge_requests_enabled: coerceBooleanString
      .optional()
      .describe("Merge requests enabled"),
    min_access_level: z.coerce.number().optional().describe("Minimum access level"),
    topic: z.string().optional().describe("Topic tag"),
  })
  .merge(PaginationOptionsSchema);

// Label operation schemas
export const ListLabelsSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    with_counts: coerceBooleanString
      .optional()
      .describe("Whether to include issue and merge request counts"),
    include_ancestor_groups: coerceBooleanString.optional().describe("Include ancestor groups"),
    search: z.string().optional().describe("Keyword to filter labels by"),
  })
  .merge(PaginationOptionsSchema);

export const GetLabelSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  label_id: z.coerce.string().describe("The ID or title of a project's label"),
  include_ancestor_groups: coerceBooleanString.optional().describe("Include ancestor groups"),
});

export const CreateLabelSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  name: z.string().describe("The name of the label"),
  color: z
    .string()
    .describe("The color of the label given in 6-digit hex notation with leading '#' sign"),
  description: z.string().optional().describe("The description of the label"),
  priority: z.coerce.number().nullable().optional().describe("The priority of the label"),
});

export const UpdateLabelSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  label_id: z.coerce.string().describe("The ID or title of a project's label"),
  new_name: z.string().optional().describe("The new name of the label"),
  color: z
    .string()
    .optional()
    .describe("The color of the label given in 6-digit hex notation with leading '#' sign"),
  description: z.string().optional().describe("The new description of the label"),
  priority: z.coerce.number().nullable().optional().describe("The new priority of the label"),
});

export const DeleteLabelSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  label_id: z.coerce.string().describe("The ID or title of a project's label"),
});

// Group projects schema
export const ListGroupProjectsSchema = z
  .object({
    group_id: z.coerce.string().describe("Group ID or path"),
    include_subgroups: coerceBooleanString.optional().describe("Include projects from subgroups"),
    search: z.string().optional().describe("Search term to filter projects"),
    order_by: z
      .enum(["name", "path", "created_at", "updated_at", "last_activity_at"])
      .optional()
      .describe("Field to sort by"),
    sort: z.enum(["asc", "desc"]).optional().describe("Sort direction"),
    archived: coerceBooleanString.optional().describe("Filter for archived projects"),
    visibility: z
      .enum(["public", "internal", "private"])
      .optional()
      .describe("Filter by project visibility"),
    with_issues_enabled: coerceBooleanString
      .optional()
      .describe("Filter projects with issues feature enabled"),
    with_merge_requests_enabled: coerceBooleanString
      .optional()
      .describe("Filter projects with merge requests feature enabled"),
    min_access_level: z.coerce.number().optional().describe("Filter by minimum access level"),
    with_programming_language: z.string().optional().describe("Filter by programming language"),
    starred: coerceBooleanString.optional().describe("Filter by starred projects"),
    statistics: coerceBooleanString.optional().describe("Include project statistics"),
    with_custom_attributes: coerceBooleanString.optional().describe("Include custom attributes"),
    with_security_reports: coerceBooleanString.optional().describe("Include security reports"),
    topic: z.string().optional().describe("Filter by topic (projects tagged with this topic)"),
  })
  .merge(PaginationOptionsSchema);

// Add wiki operation schemas
export const ListWikiPagesSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    with_content: coerceBooleanString.optional().describe("Include content of the wiki pages"),
    render_html: coerceBooleanString
      .optional()
      .describe("Return rendered HTML content and include front_matter (e.g., the custom title)"),
  })
  .merge(PaginationOptionsSchema);

export const GetWikiPageSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  slug: z.string().describe("Slug of the wiki page (will be URL-encoded internally)"),
  render_html: coerceBooleanString
    .optional()
    .describe("Return rendered HTML content and include front_matter (e.g., the custom title)"),
});
export const CreateWikiPageSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  title: z.string().describe("Title of the wiki page"),
  content: z.string().describe("Content of the wiki page"),
  format: z.string().optional().describe("Content format, e.g., markdown, rdoc"),
});
export const UpdateWikiPageSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  slug: z.string().describe("Slug of the wiki page (will be URL-encoded internally)"),
  title: z
    .string()
    .optional()
    .describe(
      "New title of the wiki page. WARNING: setting this renames the page and changes its slug/URL (for nested pages it can also move the page to a different path), which breaks existing links. To change only the displayed title while keeping the URL, omit this parameter and instead set a `title:` field in the content's YAML front matter."
    ),
  content: z.string().optional().describe("New content of the wiki page"),
  format: z.string().optional().describe("Content format, e.g., markdown, rdoc"),
});

export const DeleteWikiPageSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  slug: z.string().describe("Slug of the wiki page (will be URL-encoded internally)"),
});

// Define wiki response schemas
export const GitLabWikiPageSchema = z.object({
  title: z.string(),
  slug: z.string(),
  format: z.string(),
  content: z.string().optional(),
  front_matter: z.record(z.string(), z.unknown()).optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

// Group Wiki operation schemas
export const ListGroupWikiPagesSchema = z
  .object({
    group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
    with_content: coerceBooleanString.optional().describe("Include content of the wiki pages"),
    render_html: coerceBooleanString
      .optional()
      .describe("Return rendered HTML content and include front_matter (e.g., the custom title)"),
  })
  .merge(PaginationOptionsSchema);

export const GetGroupWikiPageSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  slug: z.string().describe("Slug of the wiki page (will be URL-encoded internally)"),
  render_html: coerceBooleanString
    .optional()
    .describe("Return rendered HTML content and include front_matter (e.g., the custom title)"),
});

export const CreateGroupWikiPageSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  title: z.string().describe("Title of the wiki page"),
  content: z.string().describe("Content of the wiki page"),
  format: z.string().optional().describe("Content format, e.g., markdown, rdoc"),
});

export const UpdateGroupWikiPageSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  slug: z.string().describe("Slug of the wiki page (will be URL-encoded internally)"),
  title: z
    .string()
    .optional()
    .describe(
      "New title of the wiki page. WARNING: setting this renames the page and changes its slug/URL (for nested pages it can also move the page to a different path), which breaks existing links. To change only the displayed title while keeping the URL, omit this parameter and instead set a `title:` field in the content's YAML front matter."
    ),
  content: z.string().optional().describe("New content of the wiki page"),
  format: z.string().optional().describe("Content format, e.g., markdown, rdoc"),
});

export const DeleteGroupWikiPageSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  slug: z.string().describe("Slug of the wiki page (will be URL-encoded internally)"),
});

// Merge Request Thread position schema - used for diff notes
// Extremely flexible position schema for API responses - accepts any structure

// Strict position schema for creating draft notes and merge request threads
export const MergeRequestThreadPositionCreateSchema = z.object({
  base_sha: z
    .string()
    .describe(
      "REQUIRED: Base commit SHA in the source branch. Get this from merge request diff_refs.base_sha."
    ),
  head_sha: z
    .string()
    .describe(
      "REQUIRED: SHA referencing HEAD of the source branch. Get this from merge request diff_refs.head_sha."
    ),
  start_sha: z
    .string()
    .describe(
      "REQUIRED: SHA referencing the start commit of the source branch. Get this from merge request diff_refs.start_sha."
    ),
  position_type: z
    .enum(["text", "image", "file"])
    .describe(
      "REQUIRED: Position type. Use 'text' for code diffs, 'image' for image diffs, 'file' for file-level comments."
    ),
  new_path: z
    .string()
    .nullable()
    .optional()
    .describe(
      "File path after changes. REQUIRED for most diff comments. Use same as old_path if file wasn't renamed."
    ),
  old_path: z
    .string()
    .nullable()
    .optional()
    .describe(
      "File path before changes. REQUIRED for most diff comments. Use same as new_path if file wasn't renamed."
    ),
  new_line: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Line number in modified file (after changes). Use for added lines or context lines. NULL for deleted lines. For single-line comments on new lines."
    ),
  old_line: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Line number in original file (before changes). Use for deleted lines or context lines. NULL for added lines. For single-line comments on old lines."
    ),
  line_range: LineRangeSchema.nullable()
    .optional()
    .describe(
      "MULTILINE COMMENTS: Specify start/end line positions for commenting on multiple lines. Alternative to single old_line/new_line."
    ),
  width: z
    .number()
    .optional()
    .describe("IMAGE DIFFS ONLY: Width of the image (for position_type='image')."),
  height: z
    .number()
    .optional()
    .describe("IMAGE DIFFS ONLY: Height of the image (for position_type='image')."),
  x: z
    .number()
    .optional()
    .describe("IMAGE DIFFS ONLY: X coordinate on the image (for position_type='image')."),
  y: z
    .number()
    .optional()
    .describe("IMAGE DIFFS ONLY: Y coordinate on the image (for position_type='image')."),
});

// Schema for creating/sending position to GitLab API (stricter)
export const MergeRequestThreadPositionSchema = z.object({
  base_sha: z
    .string()
    .describe(
      "REQUIRED: Base commit SHA in the source branch. Get this from merge request diff_refs.base_sha."
    ),
  head_sha: z
    .string()
    .describe(
      "REQUIRED: SHA referencing HEAD of the source branch. Get this from merge request diff_refs.head_sha."
    ),
  start_sha: z
    .string()
    .describe(
      "REQUIRED: SHA referencing the start commit of the source branch. Get this from merge request diff_refs.start_sha."
    ),
  position_type: z
    .enum(["text", "image", "file"])
    .describe(
      "REQUIRED: Position type. Use 'text' for code diffs, 'image' for image diffs, 'file' for file-level comments."
    ),
  new_path: z
    .string()
    .nullable()
    .optional()
    .describe(
      "File path after changes. REQUIRED for most diff comments. Use same as old_path if file wasn't renamed."
    ),
  old_path: z
    .string()
    .nullable()
    .optional()
    .describe(
      "File path before changes. REQUIRED for most diff comments. Use same as new_path if file wasn't renamed."
    ),
  new_line: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Line number in modified file (after changes). Use for added lines or context lines. NULL for deleted lines. For single-line comments on new lines."
    ),
  old_line: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Line number in original file (before changes). Use for deleted lines or context lines. NULL for added lines. For single-line comments on old lines."
    ),
  line_range: LineRangeSchema.nullable()
    .optional()
    .describe(
      "MULTILINE COMMENTS: Specify start/end line positions for commenting on multiple lines. Alternative to single old_line/new_line."
    ),
  width: z
    .number()
    .nullable()
    .optional()
    .describe("IMAGE DIFFS ONLY: Width of the image (for position_type='image')."),
  height: z
    .number()
    .nullable()
    .optional()
    .describe("IMAGE DIFFS ONLY: Height of the image (for position_type='image')."),
  x: z
    .number()
    .nullable()
    .optional()
    .describe("IMAGE DIFFS ONLY: X coordinate on the image (for position_type='image')."),
  y: z
    .number()
    .nullable()
    .optional()
    .describe("IMAGE DIFFS ONLY: Y coordinate on the image (for position_type='image')."),
});

const optionalMergeRequestThreadPosition = z.preprocess(
  omitIncompleteMergeRequestPosition,
  MergeRequestThreadPositionSchema.optional()
);

// Draft Notes API schemas
// Response shape follows Draft Notes API (not Notes API): note, author_id,
// line_code, merge_request_id, commit_id — no created_at/updated_at.
export const GitLabDraftNoteSchema = z
  .object({
    id: z.coerce.string(),
    author_id: z.coerce.number().nullable().optional(),
    author: GitLabUserSchema.optional(),
    body: z.string().optional(),
    note: z.string().optional(), // Draft Notes API uses 'note'; keep 'body' for callers
    line_code: z.string().nullable().optional(),
    merge_request_id: z.coerce.number().nullable().optional(),
    commit_id: z.string().nullable().optional(),
    discussion_id: z.string().nullable().optional(),
    position: z.record(z.string(), z.unknown()).nullable().optional(),
    resolve_discussion: z.coerce.boolean().optional(),
  })
  .transform(data => ({
    id: data.id,
    author_id: data.author_id ?? null,
    author: data.author,
    body: data.body || data.note || "",
    line_code: data.line_code ?? null,
    merge_request_id: data.merge_request_id ?? null,
    commit_id: data.commit_id ?? null,
    discussion_id: data.discussion_id ?? null,
    position: data.position,
    resolve_discussion: data.resolve_discussion,
  }));

export type GitLabDraftNote = z.infer<typeof GitLabDraftNoteSchema>;

// Get draft note schema
export const GetDraftNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  draft_note_id: z.coerce.string().describe("The ID of the draft note"),
});

// List draft notes schema
export const ListDraftNotesSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
});

// Create draft note schema
export const CreateDraftNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  body: z.string().describe("The content of the draft note"),
  in_reply_to_discussion_id: z.coerce
    .string()
    .optional()
    .describe("The ID of a discussion the draft note replies to"),
  position: optionalMergeRequestThreadPosition.describe("Position when creating a diff note"),
  resolve_discussion: coerceBooleanString
    .optional()
    .describe("Whether to resolve the discussion when publishing"),
});

// Update draft note schema
export const UpdateDraftNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  draft_note_id: z.coerce.string().describe("The ID of the draft note"),
  body: z.string().optional().describe("The content of the draft note"),
  position: optionalMergeRequestThreadPosition.describe("Position when creating a diff note"),
  resolve_discussion: coerceBooleanString
    .optional()
    .describe("Whether to resolve the discussion when publishing"),
});

// Delete draft note schema
export const DeleteDraftNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  draft_note_id: z.coerce.string().describe("The ID of the draft note"),
});

// Publish draft note schema
export const PublishDraftNoteSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  draft_note_id: z.coerce.string().describe("The ID of the draft note"),
});

// Bulk publish draft notes schema
export const BulkPublishDraftNotesSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  reviewer_state: z
    .enum(["requested_changes", "reviewed"])
    .optional()
    .describe(
      "Set reviewer review state after publishing (GitLab 19.2+). Does not record a formal approval. Works even with no draft notes."
    ),
  note: z
    .string()
    .optional()
    .describe("Summary note body to post on the merge request (GitLab 19.2+)"),
  internal: coerceBooleanString
    .optional()
    .describe("If true, the summary note is internal (GitLab 19.2+, default false)"),
});

// Schema for creating a new merge request thread
export const CreateMergeRequestThreadSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  body: z.string().describe("The content of the thread"),
  position: optionalMergeRequestThreadPosition.describe("Position when creating a diff note"),
  created_at: z.string().optional().describe("Date the thread was created at (ISO 8601 format)"),
});

export const ResolveMergeRequestThreadSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  discussion_id: z.coerce.string().describe("The ID of a thread"),
  resolved: coerceBooleanString.describe("Whether to resolve the thread"),
});

// Milestone related schemas
// Schema for listing project milestones
export const ListProjectMilestonesSchema = ProjectParamsSchema.extend({
  iids: z
    .array(z.coerce.number())
    .optional()
    .describe(
      "Return only the milestones having the given iid. An empty array is treated as no filter and is left out of the request."
    ),
  state: z
    .enum(["active", "closed"])
    .optional()
    .describe("Return only active or closed milestones"),
  title: z
    .string()
    .optional()
    .describe("Return only milestones with a title matching the provided string"),
  search: z
    .string()
    .optional()
    .describe("Return only milestones with a title or description matching the provided string"),
  include_ancestors: coerceBooleanString.optional().describe("Include ancestor groups"),
  updated_before: z
    .string()
    .optional()
    .describe("Return milestones updated before the specified date (ISO 8601 format)"),
  updated_after: z
    .string()
    .optional()
    .describe("Return milestones updated after the specified date (ISO 8601 format)"),
}).merge(PaginationOptionsSchema);

// Schema for getting a single milestone
export const GetProjectMilestoneSchema = ProjectParamsSchema.extend({
  milestone_id: z.coerce
    .string()
    .describe(
      "Project milestone id (not iid, the number in its web URL). list_milestones returns both."
    ),
});

// Schema for creating a new milestone
export const CreateProjectMilestoneSchema = ProjectParamsSchema.extend({
  title: z.string().describe("The title of the milestone"),
  description: z.string().optional().describe("The description of the milestone"),
  due_date: z.string().optional().describe("The due date of the milestone (YYYY-MM-DD)"),
  start_date: z.string().optional().describe("The start date of the milestone (YYYY-MM-DD)"),
});

// Schema for editing a milestone
export const EditProjectMilestoneSchema = GetProjectMilestoneSchema.extend({
  title: z.string().optional().describe("The title of the milestone"),
  description: z.string().optional().describe("The description of the milestone"),
  due_date: z.string().optional().describe("The due date of the milestone (YYYY-MM-DD)"),
  start_date: z.string().optional().describe("The start date of the milestone (YYYY-MM-DD)"),
  state_event: z
    .enum(["close", "activate"])
    .optional()
    .describe("The state event of the milestone"),
});

// Schema for deleting a milestone
export const DeleteProjectMilestoneSchema = GetProjectMilestoneSchema;

// Schema for getting issues assigned to a milestone
export const GetMilestoneIssuesSchema =
  GetProjectMilestoneSchema.merge(PaginationOptionsSchema);

// Schema for getting merge requests assigned to a milestone
export const GetMilestoneMergeRequestsSchema =
  GetProjectMilestoneSchema.merge(PaginationOptionsSchema);

// Schema for promoting a project milestone to a group milestone
export const PromoteProjectMilestoneSchema = GetProjectMilestoneSchema;

// Schema for getting burndown chart events for a milestone
export const GetMilestoneBurndownEventsSchema =
  GetProjectMilestoneSchema.merge(PaginationOptionsSchema);

// Group milestone schemas (mirror project milestones against /groups/:id/milestones)
export const ListGroupMilestonesSchema = z
  .object({
    group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
    iids: z
      .array(z.coerce.number())
      .optional()
      .describe(
      "Return only the milestones having the given iid. An empty array is treated as no filter and is left out of the request."
    ),
    state: z
      .enum(["active", "closed"])
      .optional()
      .describe("Return only active or closed milestones"),
    title: z
      .string()
      .optional()
      .describe("Return only milestones with a title matching the provided string"),
    search: z
      .string()
      .optional()
      .describe("Return only milestones with a title or description matching the provided string"),
    include_ancestors: coerceBooleanString.optional().describe("Include ancestor groups"),
    include_descendants: coerceBooleanString.optional().describe("Include descendant groups"),
    updated_before: z
      .string()
      .optional()
      .describe("Return milestones updated before the specified date (ISO 8601 format)"),
    updated_after: z
      .string()
      .optional()
      .describe("Return milestones updated after the specified date (ISO 8601 format)"),
  })
  .merge(PaginationOptionsSchema);

export const GetGroupMilestoneSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  milestone_id: z.coerce
    .string()
    .describe(
      "Group milestone id (not iid, the number in its web URL). list_group_milestones returns both."
    ),
});

export const CreateGroupMilestoneSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  title: z.string().describe("The title of the milestone"),
  description: z.string().optional().describe("The description of the milestone"),
  due_date: z.string().optional().describe("The due date of the milestone (YYYY-MM-DD)"),
  start_date: z.string().optional().describe("The start date of the milestone (YYYY-MM-DD)"),
});

export const EditGroupMilestoneSchema = GetGroupMilestoneSchema.extend({
  title: z.string().optional().describe("The title of the milestone"),
  description: z.string().optional().describe("The description of the milestone"),
  due_date: z.string().optional().describe("The due date of the milestone (YYYY-MM-DD)"),
  start_date: z.string().optional().describe("The start date of the milestone (YYYY-MM-DD)"),
  state_event: z
    .enum(["close", "activate"])
    .optional()
    .describe("The state event of the milestone"),
});

export const DeleteGroupMilestoneSchema = GetGroupMilestoneSchema;

export const GetGroupMilestoneIssuesSchema =
  GetGroupMilestoneSchema.merge(PaginationOptionsSchema);

export const GetGroupMilestoneMergeRequestsSchema =
  GetGroupMilestoneSchema.merge(PaginationOptionsSchema);

export const GetGroupMilestoneBurndownEventsSchema =
  GetGroupMilestoneSchema.merge(PaginationOptionsSchema);

// Add schemas for commit operations
export const ListCommitsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  ref_name: z.string().optional().describe("Branch, tag, or revision range. Default: default branch."),
  since: z.string().optional().describe("Commits on or after this ISO 8601 datetime"),
  until: z.string().optional().describe("Commits on or before this ISO 8601 datetime"),
  path: z.string().optional().describe("File path"),
  author: z.string().optional().describe("Commit author"),
  all: coerceBooleanString.optional().describe("Every commit in the repository"),
  with_stats: coerceBooleanString.optional().describe("Include per-commit stats"),
  first_parent: coerceBooleanString.optional().describe("Follow only the first parent of merges"),
  order: z.enum(["default", "topo"]).optional().describe("default or topo"),
  trailers: coerceBooleanString.optional().describe("Include Git trailers"),
  page: z.coerce.number().optional().describe("Page number (default 1)"),
  per_page: z.coerce.number().optional().describe("Items per page (max 100, default 20)"),
});

export const GetCommitSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or complete URL-encoded path to project"),
  sha: z.string().describe("The commit hash or name of a repository branch or tag"),
  stats: coerceBooleanString.optional().describe("Include commit stats"),
});

export const GetCommitDiffSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or complete URL-encoded path to project"),
  sha: z.string().describe("The commit hash or name of a repository branch or tag"),
  full_diff: coerceBooleanString
    .optional()
    .describe("Whether to return the full diff or only first page (default: false)"),
});

export const GetFileBlameSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or complete URL-encoded path to project"),
    file_path: z.string().describe("The full path of the file to blame, relative to repo root"),
    ref: z.string().describe("The name of branch, tag or commit (required by GitLab blame API)"),
    range_start: z.coerce
      .number()
      .int()
      .optional()
      .describe(
        "First line of the blame range (inclusive, 1-based). Both range[start] and range[end] must be set together."
      ),
    range_end: z.coerce
      .number()
      .int()
      .optional()
      .describe(
        "Last line of the blame range (inclusive, 1-based). Both range[start] and range[end] must be set together."
      ),
  })
  .refine(v => (v.range_start === undefined) === (v.range_end === undefined), {
    message:
      "range_start and range_end must be provided together (both or neither). Passing only one silently returned full-file blame on GitLab side.",
    path: ["range_end"],
  })
  .refine(
    v => v.range_start === undefined || v.range_end === undefined || v.range_start <= v.range_end,
    {
      message: "range_start must be less than or equal to range_end.",
      path: ["range_start"],
    }
  );
export type GetFileBlameOptions = z.infer<typeof GetFileBlameSchema>;

export const GitLabBlameEntrySchema = z.object({
  lines: z.array(z.string()).describe("Source lines covered by this blame range"),
  commit: z
    .object({
      id: z.string(),
      parent_ids: z.array(z.string()).optional(),
      message: z.string().optional(),
      authored_date: z.string().optional(),
      author_name: z.string().optional(),
      author_email: z.string().optional(),
      committed_date: z.string().optional(),
      committer_name: z.string().optional(),
      committer_email: z.string().optional(),
    })
    .passthrough(),
});
export type GitLabBlameEntry = z.infer<typeof GitLabBlameEntrySchema>;

export const ListCommitStatusesSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or complete URL-encoded path to project"),
    sha: z.string().describe("The commit hash or name of a repository branch or tag"),
    ref: z.string().optional().describe("Filter statuses by Git ref"),
    stage: z.string().optional().describe("Filter statuses by build stage"),
    name: z.string().optional().describe("Filter statuses by status name or context"),
    pipeline_id: z.coerce.number().optional().describe("Filter statuses by pipeline ID"),
    order_by: z.enum(["id", "pipeline_id"]).optional().describe("Field to order statuses by"),
    sort: z.enum(["asc", "desc"]).optional().describe("Sort direction"),
    all: coerceBooleanString.optional().describe("Return all statuses, not only latest ones"),
  })
  .merge(PaginationOptionsSchema);

export const CreateCommitStatusSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or complete URL-encoded path to project"),
  sha: z.string().describe("The commit hash to set the status on"),
  state: z
    .enum(["pending", "running", "success", "failed", "canceled", "skipped"])
    .describe("Commit status state"),
  ref: z.string().max(255).optional().describe("The branch or tag ref"),
  name: z
    .string()
    .max(255)
    .optional()
    .describe("Status name. GitLab defaults to 'default' when omitted."),
  context: z
    .string()
    .max(255)
    .optional()
    .describe("Alias for name. Provide either name or context, not both."),
  target_url: z.string().max(255).optional().describe("Target URL associated with this status"),
  description: z.string().max(255).optional().describe("Short status description"),
  coverage: z.coerce.number().optional().describe("Total code coverage for this status"),
  pipeline_id: z.coerce.number().optional().describe("Pipeline ID to attach the status to"),
});

// Schema for listing issues assigned to the current user
export const MyIssuesSchema = z.object({
  project_id: z
    .string()
    .optional()
    .describe("Project ID or URL-encoded path (optional to search across all accessible projects)"),
  state: z
    .enum(["opened", "closed", "all"])
    .optional()
    .describe("Return issues with a specific state (default: opened)"),
  labels: coerceStringArray.optional().describe("Array of label names to filter by"),
  milestone: z.string().optional().describe("Milestone title to filter by"),
  search: z.string().optional().describe("Search for specific terms in title and description"),
  created_after: z
    .string()
    .optional()
    .describe("Return issues created after the given time (ISO 8601)"),
  created_before: z
    .string()
    .optional()
    .describe("Return issues created before the given time (ISO 8601)"),
  updated_after: z
    .string()
    .optional()
    .describe("Return issues updated after the given time (ISO 8601)"),
  updated_before: z
    .string()
    .optional()
    .describe("Return issues updated before the given time (ISO 8601)"),
  per_page: z.coerce
    .number()
    .optional()
    .describe("Number of items per page (default: 20, max: 100)"),
  page: z.coerce.number().optional().describe("Page number for pagination (default: 1)"),
});

// Schema for listing project members
export const ListProjectMembersSchema = z.object({
  project_id: z.string().describe("Project ID or URL-encoded path"),
  query: z.string().optional().describe("Search for members by name or username"),
  user_ids: z.array(z.coerce.number()).optional().describe("Filter by user IDs"),
  skip_users: z.array(z.coerce.number()).optional().describe("User IDs to exclude"),
  include_inheritance: coerceBooleanString
    .optional()
    .describe("Include inherited members. Defaults to false."),
  per_page: z.coerce
    .number()
    .optional()
    .describe("Number of items per page (default: 20, max: 100)"),
  page: z.coerce.number().optional().describe("Page number for pagination (default: 1)"),
});

// Schema for listing group members
export const ListGroupMembersSchema = z.object({
  group_id: z.string().describe("Group ID or URL-encoded path"),
  query: z.string().optional().describe("Search for members by name or username"),
  user_ids: z.array(z.coerce.number()).optional().describe("Filter by user IDs"),
  skip_users: z.array(z.coerce.number()).optional().describe("User IDs to exclude"),
  include_inheritance: coerceBooleanString
    .optional()
    .describe("Include inherited members. Defaults to false."),
  per_page: z.coerce
    .number()
    .optional()
    .describe("Number of items per page (default: 20, max: 100)"),
  page: z.coerce.number().optional().describe("Page number for pagination (default: 1)"),
});

// Schema for GitLab project member
export const GitLabProjectMemberSchema = z.object({
  id: z.coerce.number(),
  username: z.string(),
  name: z.string(),
  state: z.string(),
  avatar_url: z.string().nullable(),
  web_url: z.string(),
  access_level: z.coerce.number(),
  access_level_description: z.string().optional(),
  created_at: z.string(),
  expires_at: z.string().nullable().optional(),
  email: z.string().optional(),
});

// Markdown upload schemas
export const GitLabMarkdownUploadSchema = z.object({
  id: z.preprocess(val => (val == null ? undefined : val), z.coerce.number().optional()),
  alt: z.string(),
  url: z.string(),
  full_path: z.string(),
  markdown: z.string(),
});

export const MarkdownUploadSchema = z.object({
  project_id: z.string().describe("Project ID or URL-encoded path of the project"),
  file_path: z
    .string()
    .describe(
      "Path to the file to upload, relative to the MCP server's working directory. Absolute paths and '..' are rejected."
    ),
});

export const MarkdownUploadRemoteSchema = z.object({
  project_id: z.string().describe("Project ID or URL-encoded path of the project"),
  content: z.string().describe("File content as base64-encoded string"),
  filename: z.string().describe("Filename for the uploaded content"),
});

// GitLab serves an upload only from the scope it was uploaded to: the project endpoint
// answers 404 for a group upload (an epic's attachment), and the group endpoint for a
// project upload. An empty project_id keeps its existing meaning (the default project).
function hasExactlyOneUploadScope(data: { project_id?: string; group_id?: string }): boolean {
  return (data.project_id !== undefined) !== (data.group_id !== undefined);
}

const EXACTLY_ONE_UPLOAD_SCOPE = {
  message:
    "Provide exactly one of project_id or group_id: project_id for a project upload, group_id for an upload in an epic or another group-level work item",
};

const UploadProjectIdSchema = z
  .string()
  .optional()
  .describe(
    "Project ID or URL-encoded path of the project the upload belongs to. Provide either project_id or group_id, not both."
  );

const UploadGroupIdSchema = z
  .string()
  .min(1, "group_id must not be empty")
  .optional()
  .describe(
    "Group ID or URL-encoded path, for an upload in an epic or another group-level work item (the work item's namespace). Provide either project_id or group_id, not both."
  );

export const DownloadAttachmentSchema = z
  .object({
    project_id: UploadProjectIdSchema,
    group_id: UploadGroupIdSchema,
    secret: z.string().describe("The 32-character secret of the upload"),
  filename: z
    .string()
    .describe(
      "The filename of the upload, copied from its URL as is, percent-encoding included (e.g. `Capture_d_e%CC%81cran.png` from `/uploads/<secret>/Capture_d_e%CC%81cran.png`): retyping accented characters can change their bytes"
    ),
  local_path: z
    .string()
    .optional()
    .describe(
      "Subdirectory of the download directory to save the file in (optional, defaults to the download directory itself). Names starting with a dot are rejected"
    ),
  metadata_only: z
    .boolean()
    .optional()
    .describe(
      "If true, return filename, mime type, and byte length without inline image bytes or a saved file. Default false keeps the existing download behavior."
    ),
  })
  .refine(hasExactlyOneUploadScope, EXACTLY_ONE_UPLOAD_SCOPE);

export const DownloadAttachmentRemoteSchema = z
  .object({
    project_id: UploadProjectIdSchema,
    group_id: UploadGroupIdSchema,
    secret: z.string().describe("The 32-character secret of the upload"),
    filename: z
      .string()
      .describe(
        "The filename of the upload, copied from its URL as is, percent-encoding included (e.g. `Capture_d_e%CC%81cran.png` from `/uploads/<secret>/Capture_d_e%CC%81cran.png`): retyping accented characters can change their bytes"
      ),
  })
  .refine(hasExactlyOneUploadScope, EXACTLY_ONE_UPLOAD_SCOPE);

export const GroupIteration = z.object({
  id: z.coerce.string(),
  iid: z.coerce.string(),
  sequence: z.coerce.number(),
  group_id: z.coerce.string(),
  title: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  state: z.coerce.number(),
  created_at: z.string(),
  updated_at: z.string(),
  due_date: z.string().optional().nullable(),
  start_date: z.string().optional().nullable(),
  web_url: z.string().optional().nullable(),
});

export const ListGroupIterationsSchema = z
  .object({
    group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
    state: z
      .enum(["opened", "upcoming", "current", "closed", "all"])
      .optional()
      .describe("Return opened, upcoming, current, closed, or all iterations."),
    search: z
      .string()
      .optional()
      .describe("Return only iterations with a title matching the provided string."),
    search_in: z
      .array(z.enum(["title", "cadence_title"]))
      .optional()
      .describe(
        "Fields in which fuzzy search should be performed with the query given in the argument search. The available options are title and cadence_title. Default is [title]."
      ),
    include_ancestors: coerceBooleanString
      .optional()
      .describe("Include iterations for group and its ancestors. Defaults to true."),
    include_descendants: coerceBooleanString
      .optional()
      .describe("Include iterations for group and its descendants. Defaults to false."),
    updated_before: z
      .string()
      .optional()
      .describe(
        "Return only iterations updated before the given datetime. Expected in ISO 8601 format (2019-03-15T08:00:00Z)."
      ),
    updated_after: z
      .string()
      .optional()
      .describe(
        "Return only iterations updated after the given datetime. Expected in ISO 8601 format (2019-03-15T08:00:00Z)."
      ),
  })
  .merge(PaginationOptionsSchema);

/**
 * A required identifier that also accepts a numeric JSON value.
 *
 * `z.coerce.string()` would accept numbers too, but it turns a missing value into the
 * string "undefined", so an omitted ID would pass validation. Converting only numbers
 * keeps a missing or empty ID a validation error.
 */
const requiredIterationIdentifier = (description: string) =>
  z
    .preprocess(value => (typeof value === "number" ? String(value) : value), z.string().min(1))
    .describe(description);

/** Same as {@link requiredIterationIdentifier}, for an optional identifier. */
const optionalIterationIdentifier = (description: string) =>
  z
    .preprocess(
      value => (typeof value === "number" ? String(value) : value),
      z.string().min(1).optional()
    )
    .describe(description);

export const GetGroupIterationSchema = z.object({
  group_id: requiredIterationIdentifier("Group ID or URL-encoded path"),
  iteration_id: requiredIterationIdentifier("Iteration ID, IID, or GraphQL GID"),
});

export const UpdateGroupIterationSchema = z.object({
  group_id: requiredIterationIdentifier("Group ID or URL-encoded path"),
  iteration_id: requiredIterationIdentifier("Iteration ID, IID, or GraphQL GID"),
  title: z.string().optional().describe("New iteration title"),
  description: z
    .string()
    .nullable()
    .optional()
    .describe("New iteration description; null clears it"),
  start_date: z.string().optional().describe("New start date in YYYY-MM-DD format"),
  due_date: z.string().optional().describe("New due date in YYYY-MM-DD format"),
});

export const CreateGroupIterationSchema = z.object({
  group_id: requiredIterationIdentifier("Group ID or URL-encoded path"),
  title: z.string().optional().describe("Iteration title"),
  description: z.string().optional().describe("Iteration description"),
  start_date: z.string().optional().describe("Start date in YYYY-MM-DD format"),
  due_date: z.string().optional().describe("Due date in YYYY-MM-DD format"),
  iterations_cadence_id: optionalIterationIdentifier(
    "Iteration cadence ID or GraphQL GID (gid://gitlab/Iterations::Cadence/<id>) to assign the new iteration to. Use list_group_iteration_cadences to find it."
  ),
});

export const DeleteGroupIterationSchema = z.object({
  group_id: requiredIterationIdentifier("Group ID or URL-encoded path"),
  iteration_id: requiredIterationIdentifier("Iteration ID, IID, or GraphQL GID"),
});

export const ListProjectIterationsSchema = ListGroupIterationsSchema.omit({
  group_id: true,
}).extend({
  project_id: requiredIterationIdentifier("Project ID or URL-encoded path"),
});

export const GroupIterationCadence = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().optional().nullable(),
  automatic: z.boolean().optional().nullable(),
  active: z.boolean().optional().nullable(),
  start_date: z.string().optional().nullable(),
  duration_in_weeks: z.number().optional().nullable(),
  iterations_in_advance: z.number().optional().nullable(),
  roll_over: z.boolean().optional().nullable(),
});

export const ListGroupIterationCadencesSchema = z.object({
  group_id: requiredIterationIdentifier("Group ID or URL-encoded path"),
  id: optionalIterationIdentifier(
    "Return only the cadence with this ID or GraphQL GID (gid://gitlab/Iterations::Cadence/<id>)."
  ),
  automatic: flexibleBooleanOptional.describe(
    "Return only cadences that do (true) or do not (false) generate upcoming iterations automatically."
  ),
  active: flexibleBooleanOptional.describe(
    "Return only active (true) or inactive (false) cadences."
  ),
  duration_in_weeks: z.coerce
    .number()
    .int()
    .optional()
    .describe("Return only cadences whose iterations last this many weeks."),
  title: z.string().optional().describe("Fuzzy search by cadence title."),
  include_ancestor_groups: flexibleBooleanOptional.describe(
    "Include cadences from the group's ancestor groups."
  ),
});

const iterationCadenceFields = {
  title: z.string().optional().describe("Cadence title"),
  description: z
    .string()
    .optional()
    .describe("Cadence description. Maximum length is 5000 characters."),
  duration_in_weeks: z.coerce
    .number()
    .int()
    .optional()
    .describe("Duration in weeks of the iterations within the cadence"),
  iterations_in_advance: z.coerce
    .number()
    .int()
    .optional()
    .describe("Number of future iterations to schedule in addition to the current one"),
  start_date: z
    .string()
    .optional()
    .describe("Automation start date, as a date (YYYY-MM-DD) or ISO 8601 timestamp"),
  roll_over: flexibleBooleanOptional.describe(
    "Whether unfinished issues roll over to the next iteration"
  ),
};

export const CreateGroupIterationCadenceSchema = z.object({
  group_id: requiredIterationIdentifier("Group ID or URL-encoded path"),
  automatic: coerceBooleanString.describe(
    "Whether the cadence generates upcoming iterations automatically"
  ),
  active: coerceBooleanString.describe("Whether the cadence is active"),
  ...iterationCadenceFields,
});

export const UpdateGroupIterationCadenceSchema = z.object({
  iteration_cadence_id: requiredIterationIdentifier(
    "Iteration cadence ID or GraphQL GID (gid://gitlab/Iterations::Cadence/<id>)"
  ),
  automatic: flexibleBooleanOptional.describe(
    "Whether the cadence generates upcoming iterations automatically"
  ),
  active: flexibleBooleanOptional.describe("Whether the cadence is active"),
  ...iterationCadenceFields,
});

export const DeleteGroupIterationCadenceSchema = z.object({
  iteration_cadence_id: requiredIterationIdentifier(
    "Iteration cadence ID or GraphQL GID (gid://gitlab/Iterations::Cadence/<id>)"
  ),
});

// Events API schemas
export const GitLabEventAuthorSchema = z.object({
  id: z.coerce.string(),
  name: z.string(),
  username: z.string(),
  state: z.string(),
  avatar_url: z.string().nullable(),
  web_url: z.string(),
});

export const GitLabEventSchema = z
  .object({
    id: z.coerce.string(),
    project_id: z.coerce.string(),
    action_name: z.string(),
    target_id: z.coerce.string().nullable(),
    target_iid: z.coerce.string().nullable(),
    target_type: z.string().nullable(),
    author_id: z.coerce.string(),
    target_title: z.string().nullable(),
    created_at: z.string(),
    author: GitLabEventAuthorSchema,
    author_username: z.string(),
    imported: z.coerce.boolean().optional(),
    imported_from: z.string().nullable().optional(),
  })
  .passthrough(); // Allow additional fields

// List events schema
export const ListEventsSchema = z.object({
  action: z
    .string()
    .optional()
    .describe("If defined, returns events with the specified action type"),
  target_type: z
    .enum(["epic", "issue", "merge_request", "milestone", "note", "project", "snippet", "user"])
    .optional()
    .describe("If defined, returns events with the specified target type"),
  before: z
    .string()
    .optional()
    .describe(
      "If defined, Returns events created before the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use before=2025-08-30"
    ),
  after: z
    .string()
    .optional()
    .describe(
      "If defined, Returns events created after the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use after=2025-08-28"
    ),
  scope: z.string().optional().describe("Include all events across a user's projects"),
  sort: z
    .enum(["asc", "desc"])
    .optional()
    .describe("Direction to sort the results by creation date. Default: desc"),
  page: z.coerce.number().optional().describe("Returns the specified results page. Default: 1"),
  per_page: z.coerce.number().optional().describe("Number of results per page. Default: 20"),
});

// Get project events schema
export const GetProjectEventsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  action: z
    .string()
    .optional()
    .describe("If defined, returns events with the specified action type"),
  target_type: z
    .enum(["epic", "issue", "merge_request", "milestone", "note", "project", "snippet", "user"])
    .optional()
    .describe("If defined, returns events with the specified target type"),
  before: z
    .string()
    .optional()
    .describe(
      "If defined, Returns events created before the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use before=2025-08-30"
    ),
  after: z
    .string()
    .optional()
    .describe(
      "If defined, Returns events created after the specified date (YYYY-MM-DD format). To include events on 2025-08-29, use after=2025-08-28"
    ),
  sort: z
    .enum(["asc", "desc"])
    .optional()
    .describe("Direction to sort the results by creation date. Default: desc"),
  page: z.coerce.number().optional().describe("Returns the specified results page. Default: 1"),
  per_page: z.coerce.number().optional().describe("Number of results per page. Default: 20"),
});

// Merge Request Versions schemas - Response schemas based on GitLab API documentation
export const GitLabMergeRequestVersionSchema = z.object({
  id: z.coerce.number(),
  head_commit_sha: z.string(),
  base_commit_sha: z.string(),
  start_commit_sha: z.string(),
  created_at: z.string(),
  merge_request_id: z.coerce.number(),
  state: z.string(),
  real_size: z.string(),
  patch_id_sha: z.string(),
});

export const GitLabMergeRequestVersionDetailSchema = GitLabMergeRequestVersionSchema.extend({
  commits: z.array(GitLabCommitSchema),
  diffs: z.array(GitLabDiffSchema),
});

// Export types
export type GitLabAuthor = z.infer<typeof GitLabAuthorSchema>;
export type GitLabFork = z.infer<typeof GitLabForkSchema>;
export type GitLabIssue = z.infer<typeof GitLabIssueSchema>;
export type GitLabIssueWithLinkDetails = z.infer<typeof GitLabIssueWithLinkDetailsSchema>;
export type GitLabMergeRequest = z.infer<typeof GitLabMergeRequestSchema>;
export type GitLabRepository = z.infer<typeof GitLabRepositorySchema>;
export type GitLabFileContent = z.infer<typeof GitLabFileContentSchema>;
export type GitLabDirectoryContent = z.infer<typeof GitLabDirectoryContentSchema>;
export type GitLabContent = z.infer<typeof GitLabContentSchema>;
export type FileOperation = z.infer<typeof FileOperationSchema>;
export type GitLabTree = z.infer<typeof GitLabTreeSchema>;
export type GitLabCompareResult = z.infer<typeof GitLabCompareResultSchema>;
export type GitLabCommit = z.infer<typeof GitLabCommitSchema>;
export type GitLabCommitStatus = z.infer<typeof GitLabCommitStatusSchema>;
export type GitLabReference = z.infer<typeof GitLabReferenceSchema>;
export type CreateRepositoryOptions = z.infer<typeof CreateRepositoryOptionsSchema>;
export type CreateIssueOptions = z.infer<typeof CreateIssueOptionsSchema>;
export type CreateMergeRequestOptions = z.infer<typeof CreateMergeRequestOptionsSchema>;
export type CreateBranchOptions = z.infer<typeof CreateBranchOptionsSchema>;
export type GitLabCreateUpdateFileResponse = z.infer<typeof GitLabCreateUpdateFileResponseSchema>;
export type GitLabSearchResponse = z.infer<typeof GitLabSearchResponseSchema>;
export type GitLabMergeRequestDiff = z.infer<typeof GitLabDiffSchema>;
export type CreateNoteOptions = z.infer<typeof CreateNoteSchema>;
export type GitLabIssueLink = z.infer<typeof GitLabIssueLinkSchema>;
export type ListIssueDiscussionsOptions = z.infer<typeof ListIssueDiscussionsSchema>;
export type ListMergeRequestDiscussionsOptions = z.infer<typeof ListMergeRequestDiscussionsSchema>;
export type UpdateIssueNoteOptions = z.infer<typeof UpdateIssueNoteSchema>;
export type UpdateIssueDescriptionPatchOptions = z.infer<typeof UpdateIssueDescriptionPatchSchema>;
export type CreateIssueNoteOptions = z.infer<typeof CreateIssueNoteSchema>;
export type GitLabNamespace = z.infer<typeof GitLabNamespaceSchema>;
export type GitLabNamespaceExistsResponse = z.infer<typeof GitLabNamespaceExistsResponseSchema>;
export type GitLabProject = z.infer<typeof GitLabProjectSchema>;
export type GitLabTodo = z.infer<typeof GitLabTodoSchema>;
export type ListTodosOptions = z.infer<typeof ListTodosSchema>;
export type GitLabLabel = z.infer<typeof GitLabLabelSchema>;
export type ListWikiPagesOptions = z.infer<typeof ListWikiPagesSchema>;
export type GetWikiPageOptions = z.infer<typeof GetWikiPageSchema>;
export type CreateWikiPageOptions = z.infer<typeof CreateWikiPageSchema>;
export type UpdateWikiPageOptions = z.infer<typeof UpdateWikiPageSchema>;
export type DeleteWikiPageOptions = z.infer<typeof DeleteWikiPageSchema>;
export type GitLabWikiPage = z.infer<typeof GitLabWikiPageSchema>;
// Group wiki types
export type ListGroupWikiPagesOptions = z.infer<typeof ListGroupWikiPagesSchema>;
export type GetGroupWikiPageOptions = z.infer<typeof GetGroupWikiPageSchema>;
export type CreateGroupWikiPageOptions = z.infer<typeof CreateGroupWikiPageSchema>;
export type UpdateGroupWikiPageOptions = z.infer<typeof UpdateGroupWikiPageSchema>;
export type DeleteGroupWikiPageOptions = z.infer<typeof DeleteGroupWikiPageSchema>;
export type GitLabTreeItem = z.infer<typeof GitLabTreeItemSchema>;
export type GetRepositoryTreeOptions = z.infer<typeof GetRepositoryTreeSchema>;
export type MergeRequestThreadPosition = z.infer<typeof MergeRequestThreadPositionSchema>;
export type MergeRequestThreadPositionCreate = z.infer<
  typeof MergeRequestThreadPositionCreateSchema
>;
export type CreateMergeRequestThreadOptions = z.infer<typeof CreateMergeRequestThreadSchema>;
export type CreateMergeRequestDiscussionNoteOptions = z.infer<
  typeof CreateMergeRequestDiscussionNoteSchema
>;
export type GitLabPipelineJob = z.infer<typeof GitLabPipelineJobSchema>;
export type GitLabPipelineTriggerJob = z.infer<typeof GitLabPipelineTriggerJobSchema>;
export type GitLabPipeline = z.infer<typeof GitLabPipelineSchema>;
export type GitLabMergeRequestPipeline = z.infer<typeof GitLabMergeRequestPipelineSchema>;
export type GitLabCiLintResult = z.infer<typeof GitLabCiLintResultSchema>;
export type GitLabDeployment = z.infer<typeof GitLabDeploymentSchema>;
export type GitLabEnvironment = z.infer<typeof GitLabEnvironmentSchema>;
export type ListPipelinesOptions = z.infer<typeof ListPipelinesSchema>;
export type GetPipelineOptions = z.infer<typeof GetPipelineSchema>;
export type ListMergeRequestPipelinesOptions = z.infer<typeof ListMergeRequestPipelinesSchema>;
export type ListPipelineJobsOptions = z.infer<typeof ListPipelineJobsSchema>;
export type ListPipelineTriggerJobsOptions = z.infer<typeof ListPipelineTriggerJobsSchema>;
export type ValidateCiLintOptions = z.infer<typeof ValidateCiLintSchema>;
export type ValidateProjectCiLintOptions = z.infer<typeof ValidateProjectCiLintSchema>;
export type ListDeploymentsOptions = z.infer<typeof ListDeploymentsSchema>;
export type GetDeploymentOptions = z.infer<typeof GetDeploymentSchema>;
export type ListEnvironmentsOptions = z.infer<typeof ListEnvironmentsSchema>;
export type GetEnvironmentOptions = z.infer<typeof GetEnvironmentSchema>;
export type CreatePipelineOptions = z.infer<typeof CreatePipelineSchema>;
export type RetryPipelineOptions = z.infer<typeof RetryPipelineSchema>;
export type CancelPipelineOptions = z.infer<typeof CancelPipelineSchema>;
export type GitLabPipelineSchedule = z.infer<typeof GitLabPipelineScheduleSchema>;
export type GitLabPipelineScheduleVariable = z.infer<typeof GitLabPipelineScheduleVariableSchema>;
export type GitLabPipelineSchedulePlayResult = z.infer<
  typeof GitLabPipelineSchedulePlayResultSchema
>;
export type ListPipelineSchedulesOptions = z.infer<typeof ListPipelineSchedulesSchema>;
export type GetPipelineScheduleOptions = z.infer<typeof GetPipelineScheduleSchema>;
export type ListPipelineSchedulePipelinesOptions = z.infer<
  typeof ListPipelineSchedulePipelinesSchema
>;
export type CreatePipelineScheduleOptions = z.infer<typeof CreatePipelineScheduleSchema>;
export type UpdatePipelineScheduleOptions = z.infer<typeof UpdatePipelineScheduleSchema>;
export type DeletePipelineScheduleOptions = z.infer<typeof DeletePipelineScheduleSchema>;
export type PlayPipelineScheduleOptions = z.infer<typeof PlayPipelineScheduleSchema>;
export type TakeOwnershipPipelineScheduleOptions = z.infer<
  typeof TakeOwnershipPipelineScheduleSchema
>;
export type GetPipelineScheduleVariableOptions = z.infer<typeof GetPipelineScheduleVariableSchema>;
export type CreatePipelineScheduleVariableOptions = z.infer<
  typeof CreatePipelineScheduleVariableSchema
>;
export type UpdatePipelineScheduleVariableOptions = z.infer<
  typeof UpdatePipelineScheduleVariableSchema
>;
export type DeletePipelineScheduleVariableOptions = z.infer<
  typeof DeletePipelineScheduleVariableSchema
>;
export type GitLabMilestones = z.infer<typeof GitLabMilestonesSchema>;
export type GitLabGroupMilestones = z.infer<typeof GitLabGroupMilestonesSchema>;
export type GitLabProjectOrGroupMilestone = z.infer<typeof GitLabProjectOrGroupMilestoneSchema>;
export type ListProjectMilestonesOptions = z.infer<typeof ListProjectMilestonesSchema>;
export type GetProjectMilestoneOptions = z.infer<typeof GetProjectMilestoneSchema>;
export type CreateProjectMilestoneOptions = z.infer<typeof CreateProjectMilestoneSchema>;
export type EditProjectMilestoneOptions = z.infer<typeof EditProjectMilestoneSchema>;
export type DeleteProjectMilestoneOptions = z.infer<typeof DeleteProjectMilestoneSchema>;
export type GetMilestoneIssuesOptions = z.infer<typeof GetMilestoneIssuesSchema>;
export type GetMilestoneMergeRequestsOptions = z.infer<typeof GetMilestoneMergeRequestsSchema>;
export type PromoteProjectMilestoneOptions = z.infer<typeof PromoteProjectMilestoneSchema>;
export type GetMilestoneBurndownEventsOptions = z.infer<typeof GetMilestoneBurndownEventsSchema>;
export type ListGroupMilestonesOptions = z.infer<typeof ListGroupMilestonesSchema>;
export type GetGroupMilestoneOptions = z.infer<typeof GetGroupMilestoneSchema>;
export type CreateGroupMilestoneOptions = z.infer<typeof CreateGroupMilestoneSchema>;
export type EditGroupMilestoneOptions = z.infer<typeof EditGroupMilestoneSchema>;
export type DeleteGroupMilestoneOptions = z.infer<typeof DeleteGroupMilestoneSchema>;
export type GetGroupMilestoneIssuesOptions = z.infer<typeof GetGroupMilestoneIssuesSchema>;
export type GetGroupMilestoneMergeRequestsOptions = z.infer<
  typeof GetGroupMilestoneMergeRequestsSchema
>;
export type GetGroupMilestoneBurndownEventsOptions = z.infer<
  typeof GetGroupMilestoneBurndownEventsSchema
>;
export type GitLabUser = z.infer<typeof GitLabUserSchema>;
export type GitLabUsersResponse = z.infer<typeof GitLabUsersResponseSchema>;
export type PaginationOptions = z.infer<typeof PaginationOptionsSchema>;
export type ListCommitsOptions = z.infer<typeof ListCommitsSchema>;
export type GetCommitOptions = z.infer<typeof GetCommitSchema>;
export type GetCommitDiffOptions = z.infer<typeof GetCommitDiffSchema>;
export type ListCommitStatusesOptions = z.infer<typeof ListCommitStatusesSchema>;
export type CreateCommitStatusOptions = z.infer<typeof CreateCommitStatusSchema>;
export type MyIssuesOptions = z.infer<typeof MyIssuesSchema>;
export type ListProjectMembersOptions = z.infer<typeof ListProjectMembersSchema>;
export type ListGroupMembersOptions = z.infer<typeof ListGroupMembersSchema>;
export type ListGroupMergeRequestsOptions = z.infer<typeof ListGroupMergeRequestsSchema>;
export type GitLabProjectMember = z.infer<typeof GitLabProjectMemberSchema>;
export type GroupIteration = z.infer<typeof GroupIteration>;
export type ListGroupIterationsOptions = z.infer<typeof ListGroupIterationsSchema>;
export type GetGroupIterationOptions = z.infer<typeof GetGroupIterationSchema>;
export type UpdateGroupIterationOptions = z.infer<typeof UpdateGroupIterationSchema>;
export type CreateGroupIterationOptions = z.infer<typeof CreateGroupIterationSchema>;
export type GroupIterationCadence = z.infer<typeof GroupIterationCadence>;
export type ListGroupIterationCadencesOptions = z.infer<typeof ListGroupIterationCadencesSchema>;
export type DeleteGroupIterationOptions = z.infer<typeof DeleteGroupIterationSchema>;
export type ListProjectIterationsOptions = z.infer<typeof ListProjectIterationsSchema>;
export type CreateGroupIterationCadenceOptions = z.infer<typeof CreateGroupIterationCadenceSchema>;
export type UpdateGroupIterationCadenceOptions = z.infer<typeof UpdateGroupIterationCadenceSchema>;
export type DeleteGroupIterationCadenceOptions = z.infer<typeof DeleteGroupIterationCadenceSchema>;

// Draft Notes type exports
export type ListDraftNotesOptions = z.infer<typeof ListDraftNotesSchema>;
export type CreateDraftNoteOptions = z.infer<typeof CreateDraftNoteSchema>;
export type UpdateDraftNoteOptions = z.infer<typeof UpdateDraftNoteSchema>;
export type DeleteDraftNoteOptions = z.infer<typeof DeleteDraftNoteSchema>;
export type PublishDraftNoteOptions = z.infer<typeof PublishDraftNoteSchema>;
export type BulkPublishDraftNotesOptions = z.infer<typeof BulkPublishDraftNotesSchema>;
export type GitLabMarkdownUpload = z.infer<typeof GitLabMarkdownUploadSchema>;
export type MarkdownUploadOptions = z.infer<typeof MarkdownUploadSchema>;
export type MarkdownUploadRemoteOptions = z.infer<typeof MarkdownUploadRemoteSchema>;

// Events API type exports
export type GitLabEvent = z.infer<typeof GitLabEventSchema>;
export type GitLabEventAuthor = z.infer<typeof GitLabEventAuthorSchema>;
export type ListEventsOptions = z.infer<typeof ListEventsSchema>;
export type GetProjectEventsOptions = z.infer<typeof GetProjectEventsSchema>;

// GraphQL generic execution schema
export const ExecuteGraphQLSchema = z.object({
  query: z.string().describe("GraphQL query string"),
  variables: z
    .record(z.string(), z.any())
    .optional()
    .describe("Variables object for the GraphQL query"),
});
export type ExecuteGraphQLOptions = z.infer<typeof ExecuteGraphQLSchema>;

// Release schemas
export const GitLabReleaseAssetLinkSchema = z.object({
  id: z.coerce.number().optional(),
  name: z.string(),
  url: z.string(),
  direct_asset_path: z.string().optional(),
  link_type: z.enum(["other", "runbook", "image", "package"]).optional(),
});

export const GitLabReleaseAssetSourceSchema = z.object({
  format: z.string(),
  url: z.string(),
});

export const GitLabReleaseAssetsSchema = z.object({
  count: z.coerce.number().optional(),
  sources: z.array(GitLabReleaseAssetSourceSchema).optional(),
  links: z.array(GitLabReleaseAssetLinkSchema).optional(),
  evidence_file_path: z.string().optional(),
});

export const GitLabReleaseEvidenceSchema = z.object({
  sha: z.string(),
  filepath: z.string(),
  collected_at: z.string(),
});

export const GitLabReleaseSchema = z.object({
  tag_name: z.string(),
  name: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  description_html: z.string().nullable().optional(),
  created_at: z.string(),
  released_at: z.string().nullable().optional(),
  author: z
    .object({
      id: z.coerce.number(),
      name: z.string(),
      username: z.string(),
      state: z.string(),
      avatar_url: z.string().nullable().optional(),
      web_url: z.string(),
    })
    .optional(),
  commit: z
    .object({
      id: z.string(),
      short_id: z.string(),
      title: z.string(),
      created_at: z.string(),
      parent_ids: z.array(z.string()),
      message: z.string(),
      author_name: z.string(),
      author_email: z.string(),
      authored_date: z.string(),
      committer_name: z.string(),
      committer_email: z.string(),
      committed_date: z.string(),
    })
    .optional(),
  milestones: z.array(GitLabProjectOrGroupMilestoneSchema).optional(),
  commit_path: z.string().optional(),
  tag_path: z.string().optional(),
  assets: GitLabReleaseAssetsSchema.optional(),
  evidences: z.array(GitLabReleaseEvidenceSchema).optional(),
  _links: z
    .object({
      closed_issues_url: z.string().optional(),
      closed_merge_requests_url: z.string().optional(),
      edit_url: z.string().optional(),
      merged_merge_requests_url: z.string().optional(),
      opened_issues_url: z.string().optional(),
      opened_merge_requests_url: z.string().optional(),
      self: z.string().optional(),
    })
    .optional(),
  upcoming_release: z.coerce.boolean().optional(),
  historical_release: z.coerce.boolean().optional(),
});

export const ListReleasesSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    order_by: z
      .enum(["released_at", "created_at"])
      .optional()
      .describe("The field to use as order. Either released_at (default) or created_at."),
    sort: z
      .enum(["desc", "asc"])
      .optional()
      .describe(
        "The direction of the order. Either desc (default) for descending order or asc for ascending order."
      ),
    include_html_description: coerceBooleanString
      .optional()
      .describe("If true, a response includes HTML rendered Markdown of the release description."),
  })
  .merge(PaginationOptionsSchema);

export const GetReleaseSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The Git tag the release is associated with"),
  include_html_description: coerceBooleanString
    .optional()
    .describe("If true, a response includes HTML rendered Markdown of the release description."),
});

export const CreateReleaseSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The tag where the release is created from"),
  name: z.string().optional().describe("The release name"),
  tag_message: z.string().optional().describe("Message to use if creating a new annotated tag"),
  description: z
    .string()
    .optional()
    .describe("The description of the release. You can use Markdown."),
  ref: z
    .string()
    .optional()
    .describe(
      "If a tag specified in tag_name doesn't exist, the release is created from ref and tagged with tag_name. It can be a commit SHA, another tag name, or a branch name."
    ),
  milestones: z
    .array(z.string())
    .optional()
    .describe(
      "The title of each milestone the release is associated with. GitLab Premium customers can specify group milestones."
    ),
  assets: z
    .object({
      links: z
        .array(
          z.object({
            name: z
              .string()
              .describe("The name of the link. Link names must be unique within the release."),
            url: z
              .string()
              .describe("The URL of the link. Link URLs must be unique within the release."),
            direct_asset_path: z
              .string()
              .optional()
              .describe("Optional path for a direct asset link."),
            link_type: z
              .enum(["other", "runbook", "image", "package"])
              .optional()
              .describe("The type of the link: other, runbook, image, package. Defaults to other."),
          })
        )
        .optional(),
    })
    .optional()
    .describe("An array of assets links"),
  released_at: z
    .string()
    .optional()
    .describe(
      "Date and time for the release. Defaults to the current time. Expected in ISO 8601 format (2019-03-15T08:00:00Z). Only provide this field if creating an upcoming or historical release."
    ),
});

export const UpdateReleaseSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The Git tag the release is associated with"),
  name: z.string().optional().describe("The release name"),
  description: z
    .string()
    .optional()
    .describe("The description of the release. You can use Markdown."),
  milestones: z
    .array(z.string())
    .optional()
    .describe(
      "The title of each milestone to associate with the release. GitLab Premium customers can specify group milestones. To remove all milestones from the release, specify []."
    ),
  released_at: z
    .string()
    .optional()
    .describe(
      "The date when the release is/was ready. Expected in ISO 8601 format (2019-03-15T08:00:00Z)."
    ),
});

export const DeleteReleaseSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The Git tag the release is associated with"),
});

export const CreateReleaseEvidenceSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The Git tag the release is associated with"),
});

// Job Artifacts schemas
export const ListJobArtifactsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
  path: z
    .string()
    .optional()
    .describe("Directory path within the artifacts archive (defaults to root)"),
  recursive: coerceBooleanString.optional().describe("Whether to list artifacts recursively"),
});

export const GitLabArtifactEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.enum(["file", "directory"]),
  size: z.coerce.number().nullish(),
  mode: z.string().nullish(),
});

export const DownloadJobArtifactsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
  local_path: z
    .string()
    .optional()
    .describe(
      "Subdirectory of the download directory to save the archive in (optional, defaults to the download directory itself). Names starting with a dot are rejected"
    ),
});

export const DownloadJobArtifactsRemoteSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
});

export const GetJobArtifactFileSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  job_id: z.coerce.string().describe("The ID of the job"),
  artifact_path: z.string().describe("Path to the file within the artifacts archive"),
});

export type GitLabArtifactEntry = z.infer<typeof GitLabArtifactEntrySchema>;
export type ListJobArtifactsOptions = z.infer<typeof ListJobArtifactsSchema>;
export type DownloadJobArtifactsOptions = z.infer<typeof DownloadJobArtifactsSchema>;
export type GetJobArtifactFileOptions = z.infer<typeof GetJobArtifactFileSchema>;

export const DownloadReleaseAssetSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The Git tag the release is associated with"),
  direct_asset_path: z
    .string()
    .describe("Path to the release asset file as specified when creating or updating its link"),
});

// Tag schemas
export const ListTagsSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    order_by: z
      .enum(["name", "updated", "version"])
      .optional()
      .describe("Return tags ordered by name, updated, or version. Default is updated."),
    sort: z.enum(["asc", "desc"]).optional().describe("Sort direction"),
    search: z
      .string()
      .optional()
      .describe(
        "Restrict on tag name. You can use ^term and term$ to find tags that begin and end with term. No other regular expressions are supported."
      ),
  })
  .merge(PaginationOptionsSchema);

export const GetTagSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The name of the tag"),
});

export const CreateTagSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The name of the tag"),
  ref: z.string().describe("Create tag using commit SHA, another tag name, or branch name"),
  message: z.string().optional().describe("Create annotated tag with message"),
});

export const DeleteTagSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The name of the tag"),
});

export const GetTagSignatureSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  tag_name: z.string().describe("The name of the tag"),
});

// Protected tags: https://docs.gitlab.com/api/protected_tags/
// Recognized create access levels are 0 (No access), 30 (Developer), and 40 (Maintainer).
const protectedTagAccessLevel = z.coerce
  .number()
  .int()
  .refine(level => [0, 30, 40].includes(level), {
    message: "Access level must be one of 0 (No access), 30 (Developer), or 40 (Maintainer)",
  });

export const ListProtectedTagsSchema = ProjectParamsSchema.merge(PaginationOptionsSchema);

export const GetProtectedTagSchema = ProjectParamsSchema.extend({
  tag_name: z.string().describe("Name of the protected tag or wildcard"),
});

function resolveProtectedTagName(tagName: string | undefined, name: string | undefined): string {
  if (tagName) {
    return tagName;
  }
  if (name) {
    return name;
  }
  return "";
}

// tag_name and name are both optional in the published JSON Schema so clients
// that validate before the call can send either field. superRefine still
// requires one of them, and the transform copies name onto tag_name.
export const ProtectTagSchema = ProjectParamsSchema.extend({
  tag_name: z
    .string()
    .optional()
    .describe(
      "Tag name or wildcard pattern to protect (for example v*). Required unless name is set."
    ),
  name: z
    .string()
    .optional()
    .describe("Alias for tag_name. Required unless tag_name is set."),
  create_access_level: protectedTagAccessLevel
    .optional()
    .describe(
      "Access level allowed to create matching tags (0=No access, 30=Developer, 40=Maintainer). GitLab default is 40 when omitted."
    ),
})
  .superRefine((data, ctx) => {
    if (!data.tag_name && !data.name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Either tag_name or name is required",
        path: ["tag_name"],
      });
    }
  })
  .transform(data => ({
    project_id: data.project_id,
    tag_name: resolveProtectedTagName(data.tag_name, data.name),
    create_access_level: data.create_access_level,
  }));

export const UnprotectTagSchema = ProjectParamsSchema.extend({
  tag_name: z.string().describe("Name of the protected tag or wildcard to unprotect"),
});

export const GitLabProtectedTagAccessLevelSchema = z.object({
  id: z.number().optional(),
  access_level: z.number().nullable().optional(),
  access_level_description: z.string().optional(),
  deploy_key_id: z.number().nullable().optional(),
  // GitLab returns null for role-based access levels (not user-/group-specific)
  user_id: z.number().nullable().optional(),
  group_id: z.number().nullable().optional(),
});

export const GitLabProtectedTagSchema = z.object({
  name: z.string(),
  create_access_levels: z.array(GitLabProtectedTagAccessLevelSchema).optional(),
});

// Tag response shape varies by GitLab version and tag type:
// - top-level created_at is not exposed by GitLab 16.0.x (Entities::Tag in v16.0.8-ee has no
//   created_at); newer versions return it, and lightweight tags return null.
// - message is null for lightweight tags.
// - release is omitted or null when no release exists; release.description may be null.
// - commit.created_at is accepted as null or omitted as a defensive loosening; GitLab usually
//   emits committed_date there, and #1015's error listed only the top-level created_at.
// name, target, commit.id and protected stay required (always emitted by GitLab).
export const GitLabTagSchema = z.object({
  name: z.string(),
  message: z.string().nullish(),
  target: z.string(),
  commit: z.object({
    id: z.string(),
    short_id: z.string(),
    title: z.string(),
    created_at: z.string().nullish(),
    parent_ids: z.array(z.string()),
    message: z.string(),
    author_name: z.string(),
    author_email: z.string(),
    authored_date: z.string(),
    committer_name: z.string(),
    committer_email: z.string(),
    committed_date: z.string(),
  }),
  release: z
    .object({
      tag_name: z.string(),
      description: z.string().nullish(),
    })
    .nullish(),
  protected: z.boolean(),
  created_at: z.string().nullish(),
});

// --- Snippet schemas ---

export const ListSnippetsSchema = z
  .object({
    project_id: z
      .coerce.string()
      .optional()
      .describe(
        "Project ID or URL-encoded path. Omit for personal snippets, or the configured project when GITLAB_PROJECT_ID / GITLAB_ALLOWED_PROJECT_IDS is set."
      ),
  })
  .merge(PaginationOptionsSchema);

export const GetSnippetSchema = z.object({
  project_id: z
    .coerce.string()
    .optional()
    .describe("Project ID or URL-encoded path. Omit for personal snippets, or the configured project when GITLAB_PROJECT_ID / GITLAB_ALLOWED_PROJECT_IDS is set."),
  snippet_id: z.coerce.number().describe("The snippet ID"),
  include_content: coerceBooleanString
    .optional()
    .default(false)
    .describe("Whether to fetch the raw file content (default: false)"),
  ref: z
    .string()
    .optional()
    .describe("Branch, tag, or commit to fetch content from. Inferred from the snippet's raw_url when omitted."),
});

export const SnippetFileSchema = z.object({
  file_path: z.string().describe("File path within the snippet (e.g., 'src/script.py')"),
  content: z.string().describe("File content"),
});

export const SnippetFileUpdateActionSchema = z
  .object({
    action: z
      .enum(["create", "update", "delete", "move"])
      .describe("Type of action to perform on the file"),
    file_path: z
      .string()
      .optional()
      .describe(
        "File path of the snippet file (required for all actions). For 'move', this is the new path; for 'create'/'update'/'delete', the target path."
      ),
    previous_path: z
      .string()
      .optional()
      .describe("Previous path of the snippet file (required for 'move')."),
    content: z
      .string()
      .optional()
      .describe("Content of the snippet file (required for 'create' and 'update')."),
  })
  .superRefine((data, ctx) => {
    if (data.file_path === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "file_path is required for all snippet file actions",
        path: ["file_path"],
      });
    }
    if ((data.action === "create" || data.action === "update") && data.content === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `content is required for action: '${data.action}'`,
        path: ["content"],
      });
    }
    if (data.action === "move" && data.previous_path === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "previous_path is required for action: 'move'",
        path: ["previous_path"],
      });
    }
  })
  .describe(
    "Multi-file snippet update action. Mirrors GitLab's PUT /snippets/:id files[] payload."
  );

export const CreateSnippetSchema = z
  .object({
    project_id: z
      .coerce.string()
      .optional()
      .describe(
        "Project ID or URL-encoded path. Omit for a personal snippet, or the configured project when GITLAB_PROJECT_ID / GITLAB_ALLOWED_PROJECT_IDS is set."
      ),
    title: z.string().describe("Snippet title"),
    file_name: z
      .string()
      .optional()
      .describe(
        "File name for a single-file snippet (e.g., 'script.py'). Use together with content. Mutually exclusive with files[]."
      ),
    content: z
      .string()
      .optional()
      .describe("File content for a single-file snippet. Use together with file_name."),
    files: z
      .array(SnippetFileSchema)
      .optional()
      .describe(
        "Array of files for a multi-file snippet. Each item needs file_path and content. Mutually exclusive with file_name/content."
      ),
    description: z.string().optional().describe("Optional snippet description"),
    visibility: z
      .enum(["private", "internal", "public"])
      .optional()
      .describe("Snippet visibility (default: private)"),
  })
  .refine(
    data =>
      (data.files !== undefined && data.files.length > 0) ||
      (data.file_name !== undefined && data.content !== undefined),
    {
      message: "Provide either files[] (multi-file) or both file_name and content (single-file)",
      path: ["files"],
    }
  )
  .refine(
    data =>
      !(
        data.files !== undefined &&
        (data.file_name !== undefined || data.content !== undefined)
      ),
    {
      message: "Cannot mix files[] with file_name/content — pick one shape",
      path: ["files"],
    }
  );

export const UpdateSnippetSchema = z
  .object({
    project_id: z
      .coerce.string()
      .optional()
      .describe("Project ID or URL-encoded path. Omit for personal snippets, or the configured project when GITLAB_PROJECT_ID / GITLAB_ALLOWED_PROJECT_IDS is set."),
    snippet_id: z.coerce.number().describe("The snippet ID to update"),
    title: z.string().optional().describe("New title"),
    file_name: z
      .string()
      .optional()
      .describe(
        "File name to update. Provide together with content to replace a single-file snippet's contents."
      ),
    content: z.string().optional().describe("New file content (requires file_name)"),
    files: z
      .array(SnippetFileUpdateActionSchema)
      .min(1, "files[] must be non-empty when provided")
      .optional()
      .describe(
        "Multi-file update actions. Each item has 'action' (create/update/delete/move) plus the relevant path/content fields. Use this for renames (action: 'move' with previous_path), deletions, and additions. Mutually exclusive with file_name/content."
      ),
    description: z.string().optional().describe("New description"),
    visibility: z
      .enum(["private", "internal", "public"])
      .optional()
      .describe("New visibility"),
  })
  .refine(
    data =>
      data.title !== undefined ||
      data.content !== undefined ||
      data.file_name !== undefined ||
      data.files !== undefined ||
      data.description !== undefined ||
      data.visibility !== undefined,
    { message: "At least one field must be provided to update" }
  )
  .refine(
    data =>
      !(
        data.files !== undefined &&
        (data.file_name !== undefined || data.content !== undefined)
      ),
    {
      message: "Cannot mix files[] with file_name/content — pick one shape",
      path: ["files"],
    }
  )
  .refine(data => !(data.content !== undefined && data.file_name === undefined), {
    message: "content requires file_name",
    path: ["content"],
  })
  .refine(data => !(data.file_name !== undefined && data.content === undefined), {
    message:
      "file_name requires content — renaming a file alone is not supported (the modern GitLab snippet API requires a files[] action with previous_path)",
    path: ["file_name"],
  });

export const DeleteSnippetSchema = z.object({
  project_id: z
    .coerce.string()
    .optional()
    .describe("Project ID or URL-encoded path. Omit for personal snippets, or the configured project when GITLAB_PROJECT_ID / GITLAB_ALLOWED_PROJECT_IDS is set."),
  snippet_id: z.coerce.number().describe("The snippet ID to delete"),
});

export const GitLabSnippetAuthorSchema = z
  .object({
    id: z.number().optional(),
    username: z.string().optional(),
    name: z.string().optional(),
    state: z.string().optional(),
    avatar_url: z.string().nullable().optional(),
    web_url: z.string().optional(),
  })
  .passthrough();

export const GitLabSnippetFileSchema = z
  .object({
    path: z.string(),
    raw_url: z.string().optional(),
  })
  .passthrough();

export const GitLabSnippetSchema = z
  .object({
    id: z.number(),
    title: z.string(),
    description: z.string().nullable().optional(),
    visibility: z.string().optional(),
    author: GitLabSnippetAuthorSchema.optional(),
    updated_at: z.string().optional(),
    created_at: z.string().optional(),
    web_url: z.string().optional(),
    raw_url: z.string().optional(),
    file_name: z.string().nullable().optional(),
    files: z.array(GitLabSnippetFileSchema).optional(),
    project_id: z.number().nullable().optional(),
  })
  .passthrough();

export type GitLabSnippet = z.infer<typeof GitLabSnippetSchema>;
export type ListSnippetsOptions = z.infer<typeof ListSnippetsSchema>;
export type GetSnippetOptions = z.infer<typeof GetSnippetSchema>;
export type CreateSnippetOptions = z.infer<typeof CreateSnippetSchema>;
export type UpdateSnippetOptions = z.infer<typeof UpdateSnippetSchema>;
export type DeleteSnippetOptions = z.infer<typeof DeleteSnippetSchema>;

export const GitLabTagSignatureSchema = z.object({
  signature_type: z.literal("X509"),
  verification_status: z.string(),
  x509_certificate: z.object({
    id: z.number(),
    subject: z.string(),
    subject_key_identifier: z.string(),
    email: z.string().nullable().optional(),
    serial_number: z.number(),
    certificate_status: z.string(),
    x509_issuer: z.object({
      id: z.number(),
      subject: z.string(),
      subject_key_identifier: z.string(),
      crl_url: z.string().nullable().optional(),
    }),
  }),
});

// Export release types
export type GitLabRelease = z.infer<typeof GitLabReleaseSchema>;
export type GitLabReleaseAssetLink = z.infer<typeof GitLabReleaseAssetLinkSchema>;
export type GitLabReleaseAssets = z.infer<typeof GitLabReleaseAssetsSchema>;
export type GitLabReleaseEvidence = z.infer<typeof GitLabReleaseEvidenceSchema>;
export type ListReleasesOptions = z.infer<typeof ListReleasesSchema>;
export type GetReleaseOptions = z.infer<typeof GetReleaseSchema>;
export type CreateReleaseOptions = z.infer<typeof CreateReleaseSchema>;
export type UpdateReleaseOptions = z.infer<typeof UpdateReleaseSchema>;
export type DeleteReleaseOptions = z.infer<typeof DeleteReleaseSchema>;
export type CreateReleaseEvidenceOptions = z.infer<typeof CreateReleaseEvidenceSchema>;

// Merge Request Versions types
export type GitLabMergeRequestVersion = z.infer<typeof GitLabMergeRequestVersionSchema>;
export type GitLabMergeRequestVersionDetail = z.infer<typeof GitLabMergeRequestVersionDetailSchema>;
export type ListMergeRequestVersionsOptions = z.infer<typeof ListMergeRequestVersionsSchema>;
export type GetMergeRequestVersionOptions = z.infer<typeof GetMergeRequestVersionSchema>;
export type DownloadReleaseAssetOptions = z.infer<typeof DownloadReleaseAssetSchema>;

// Export merge request approval types
export type ApproveMergeRequestOptions = z.infer<typeof ApproveMergeRequestSchema>;
export type UnapproveMergeRequestOptions = z.infer<typeof UnapproveMergeRequestSchema>;
export type GitLabApprovalUser = z.infer<typeof GitLabApprovalUserSchema>;
export type GitLabApprovalRule = z.infer<typeof GitLabApprovalRuleSchema>;
export type GitLabMergeRequestApprovalsResponse = z.infer<
  typeof GitLabMergeRequestApprovalsResponseSchema
>;
export type GitLabMergeRequestApprovalState = z.infer<typeof GitLabMergeRequestApprovalStateSchema>;
export type GetMergeRequestApprovalStateOptions = z.infer<
  typeof GetMergeRequestApprovalStateSchema
>;

// Export tag types
export type GitLabTag = z.infer<typeof GitLabTagSchema>;
export type GitLabTagSignature = z.infer<typeof GitLabTagSignatureSchema>;
export type ListTagsOptions = z.infer<typeof ListTagsSchema>;
export type GetTagOptions = z.infer<typeof GetTagSchema>;
export type CreateTagOptions = z.infer<typeof CreateTagSchema>;
export type DeleteTagOptions = z.infer<typeof DeleteTagSchema>;
export type GetTagSignatureOptions = z.infer<typeof GetTagSignatureSchema>;

// --- Work item schemas (GraphQL-based) ---

// Case-insensitive work item type enum (accepts "ISSUE", "Issue", "issue")
// Case-insensitive enum: lowercase the input, then validate against allowed values.
// (z.preprocess form so the enum stays visible to JSON Schema conversion;
// a transform().pipe() chain only exposes its input side as a plain string.)
const workItemTypeEnum = z.preprocess(
  v => (typeof v === "string" ? v.toLowerCase() : v),
  z.enum([
    "issue",
    "task",
    "incident",
    "test_case",
    "epic",
    "key_result",
    "objective",
    "requirement",
    "ticket",
  ])
);

const NamespaceIdOrPathSchema = z.coerce
  .string()
  .describe(
    "Project ID, URL-encoded project path, group path, or explicit namespace prefix for ambiguous numeric IDs (e.g. 'group/subgroup', 'group:123', or 'project:123')"
  );

// Common params for work item tools
const WorkItemParamsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID (IID) of the work item"),
});

export const GetWorkItemSchema = WorkItemParamsSchema;

export const ListWorkItemsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  types: z
    .array(workItemTypeEnum)
    .optional()
    .describe("Filter by work item types. If not set, returns all types."),
  state: z.enum(["opened", "closed"]).optional().describe("Filter by state"),
  search: z.string().optional().describe("Search in title and description"),
  assignee_usernames: z.array(z.string()).optional().describe("Filter by assignee usernames"),
  label_names: z.array(z.string()).optional().describe("Filter by label names"),
  first: z.coerce
    .number()
    .optional()
    .default(20)
    .describe("Number of items to return (max 100). Default 20."),
  after: z
    .string()
    .optional()
    .describe("Cursor for pagination (from previous response's endCursor)"),
});

export const CreateWorkItemSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  title: z.string().describe("Title of the work item"),
  type: workItemTypeEnum
    .optional()
    .default("issue")
    .describe("Type of work item to create. Defaults to 'issue'."),
  description: z.string().optional().describe("Description of the work item (Markdown supported)"),
  labels: coerceStringArray.optional().describe("Array of label names to assign"),
  assignee_usernames: coerceStringArray.optional().describe("Array of usernames to assign"),
  parent_iid: z.coerce.number().optional().describe("IID of the parent work item to set hierarchy"),
  weight: z.coerce.number().optional().describe("Weight of the work item"),
  health_status: z
    .enum(["onTrack", "needsAttention", "atRisk"])
    .optional()
    .describe("Set health status"),
  start_date: z.string().optional().describe("Start date in YYYY-MM-DD format"),
  due_date: z.string().optional().describe("Due date in YYYY-MM-DD format"),
  milestone_id: z
    .string()
    .optional()
    .describe(
      "Milestone ID (GitLab global ID format, e.g. 'gid://gitlab/Milestone/123', or numeric ID)"
    ),
  iteration_id: z
    .string()
    .optional()
    .describe(
      "Iteration ID (e.g. 'gid://gitlab/Iteration/123' or numeric ID). Use list_group_iterations to find available iterations."
    ),
  confidential: coerceBooleanString.optional().describe("Set confidentiality"),
});

export const UpdateWorkItemSchema = WorkItemParamsSchema.extend({
  title: z.string().optional().describe("New title"),
  description: z.string().optional().describe("New description (Markdown supported)"),
  add_labels: coerceStringArray.optional().describe("Label names to add"),
  remove_labels: coerceStringArray.optional().describe("Label names to remove"),
  assignee_usernames: coerceStringArray
    .optional()
    .describe("Set assignees by username (replaces existing)"),
  state_event: z.enum(["close", "reopen"]).optional().describe("Close or reopen the work item"),
  weight: z.coerce.number().optional().describe("Set weight (issues, tasks, epics only)"),
  status: z
    .string()
    .optional()
    .describe("Set status by ID. Use list_work_item_statuses to get available status IDs."),
  parent_iid: z.coerce
    .number()
    .optional()
    .describe(
      "Set parent work item by IID. Use with parent_project_id if parent is in a different project."
    ),
  parent_project_id: z.coerce
    .string()
    .optional()
    .describe(
      "Project ID or path of the parent work item (defaults to same project as the work item)"
    ),
  remove_parent: coerceBooleanString
    .optional()
    .describe("Set to true to remove the parent from hierarchy"),
  children_to_add: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the child work item. Defaults to the parent work item's project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the child work item"),
      })
    )
    .optional()
    .describe("Array of children to add to this work item's hierarchy"),
  children_to_remove: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the child work item. Defaults to the parent work item's project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the child work item"),
      })
    )
    .optional()
    .describe("Array of children to remove from this work item's hierarchy"),
  health_status: z
    .enum(["onTrack", "needsAttention", "atRisk"])
    .optional()
    .describe("Set health status on issues and epics"),
  start_date: z.string().optional().describe("Start date in YYYY-MM-DD format"),
  due_date: z.string().optional().describe("Due date in YYYY-MM-DD format"),
  milestone_id: z
    .string()
    .optional()
    .describe(
      "Milestone ID (GitLab global ID format, e.g. 'gid://gitlab/Milestone/123', or numeric ID)"
    ),
  iteration_id: z
    .string()
    .optional()
    .describe(
      "Iteration ID (e.g. 'gid://gitlab/Iteration/123' or numeric ID). Use list_group_iterations to find available iterations."
    ),
  remove_iteration: flexibleBooleanOptional.describe(
    "Set to true to remove the work item's iteration association. Mutually exclusive with iteration_id."
  ),
  confidential: coerceBooleanString.optional().describe("Set confidentiality"),
  linked_items_to_add: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the work item to link. Defaults to the same project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the work item to link"),
        link_type: z
          .enum(["RELATED", "BLOCKED_BY", "BLOCKS"])
          .optional()
          .default("RELATED")
          .describe("Link type: RELATED, BLOCKED_BY, or BLOCKS. Defaults to RELATED."),
      })
    )
    .optional()
    .describe("Work items to link"),
  linked_items_to_remove: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the linked work item to remove. Defaults to the same project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the linked work item to remove"),
      })
    )
    .optional()
    .describe("Linked work items to remove"),
  custom_fields: z
    .array(
      z.object({
        custom_field_id: z
          .string()
          .describe("Custom field ID (e.g. 'gid://gitlab/IssuablesCustomField/123' or numeric ID)"),
        text_value: z.string().optional().describe("Text value (for text fields)"),
        number_value: z.coerce.number().optional().describe("Number value (for number fields)"),
        selected_option_ids: z
          .array(z.string())
          .optional()
          .describe("Selected option IDs (for select fields)"),
        date_value: z
          .string()
          .optional()
          .describe("Date value in YYYY-MM-DD format (for date fields)"),
      })
    )
    .optional()
    .describe("Custom field values to set"),
  severity: z
    .enum(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"])
    .optional()
    .describe("Incident only: set severity level"),
  escalation_status: z
    .enum(["TRIGGERED", "ACKNOWLEDGED", "RESOLVED", "IGNORED"])
    .optional()
    .describe("Incident only: set escalation status"),
}).refine(args => !(args.remove_iteration && args.iteration_id !== undefined), {
  message: "Provide either iteration_id or remove_iteration, not both",
});

export const ConvertWorkItemTypeSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  new_type: workItemTypeEnum.describe("The target work item type to convert to"),
});

export const ListWorkItemStatusesSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  work_item_type: workItemTypeEnum
    .optional()
    .default("issue")
    .describe("The work item type to list available statuses for. Defaults to 'issue'."),
});

export const ListWorkItemNotesSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  page_size: z.coerce
    .number()
    .optional()
    .default(20)
    .describe("Number of discussions to return (default 20)"),
  after: z.string().optional().describe("Cursor for pagination"),
  sort: z
    .enum(["CREATED_ASC", "CREATED_DESC"])
    .optional()
    .default("CREATED_ASC")
    .describe("Sort order for discussions"),
});

export const CreateWorkItemNoteSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  body: z.string().describe("Note body (Markdown supported)"),
  internal: coerceBooleanStringDefault(false)
    .describe("Create as internal/confidential note (only visible to project members)"),
  discussion_id: z
    .string()
    .optional()
    .describe(
      "Discussion ID to reply to (for threaded replies). If omitted, creates a new top-level note."
    ),
});

export const MoveWorkItemSchema = z.object({
  project_id: z.coerce
    .string()
    .describe("Project ID, URL-encoded project path, or group path of the source namespace"),
  iid: z.coerce.number().describe("The internal ID of the work item to move"),
  target_project_id: z.coerce
    .string()
    .describe("Project ID, URL-encoded project path, or group path of the target namespace"),
});

export const ListCustomFieldDefinitionsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  work_item_type: workItemTypeEnum
    .optional()
    .default("issue")
    .describe("The work item type to list custom field definitions for. Defaults to 'issue'."),
});

// --- Emoji Reaction schemas (REST: MRs and Issues) ---

const emojiNameField = z
  .string()
  .describe("Name of the emoji without colons (e.g. 'thumbsup', 'rocket', 'eyes')");
const awardIdField = z.coerce.string().describe("The ID of the emoji reaction to delete");
const noteEmojiDiscussionField = z.coerce
  .string()
  .optional()
  .describe(
    "The ID of a discussion thread. Required for notes that are discussion replies; omit for top-level notes."
  );

export const CreateMergeRequestEmojiReactionSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  name: emojiNameField,
});

export const DeleteMergeRequestEmojiReactionSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  award_id: awardIdField,
});

export const CreateMergeRequestNoteEmojiReactionSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  note_id: z.coerce.string().describe("The ID of a note (comment or thread reply)"),
  discussion_id: noteEmojiDiscussionField,
  name: emojiNameField,
});

export const DeleteMergeRequestNoteEmojiReactionSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  note_id: z.coerce.string().describe("The ID of a note (comment or thread reply)"),
  discussion_id: noteEmojiDiscussionField,
  award_id: awardIdField,
});

export const CreateIssueEmojiReactionSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
  name: emojiNameField,
});

export const DeleteIssueEmojiReactionSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
  award_id: awardIdField,
});

export const CreateIssueNoteEmojiReactionSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
  note_id: z.coerce.string().describe("The ID of a note (comment or thread reply)"),
  discussion_id: noteEmojiDiscussionField,
  name: emojiNameField,
});

export const DeleteIssueNoteEmojiReactionSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
  note_id: z.coerce.string().describe("The ID of a note (comment or thread reply)"),
  discussion_id: noteEmojiDiscussionField,
  award_id: awardIdField,
});

// --- Emoji Reaction schemas (GraphQL: Work Items) ---

export const CreateWorkItemEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  name: emojiNameField,
});

export const DeleteWorkItemEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  name: emojiNameField,
});

export const CreateWorkItemNoteEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  note_id: z
    .string()
    .describe(
      "The GraphQL GID of the note (e.g. 'gid://gitlab/Note/123' from list_work_item_notes)"
    ),
  name: emojiNameField,
});

export const DeleteWorkItemNoteEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  note_id: z
    .string()
    .describe(
      "The GraphQL GID of the note (e.g. 'gid://gitlab/Note/123' from list_work_item_notes)"
    ),
  name: emojiNameField,
});

export const ListMergeRequestEmojiReactionsSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
});

export const ListMergeRequestNoteEmojiReactionsSchema = ProjectParamsSchema.extend({
  merge_request_iid: z.coerce.string().describe("The IID of a merge request"),
  note_id: z.coerce.string().describe("The ID of a note (comment or thread reply)"),
  discussion_id: noteEmojiDiscussionField,
});

export const ListIssueEmojiReactionsSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
});

export const ListIssueNoteEmojiReactionsSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
  note_id: z.coerce.string().describe("The ID of a note (comment or thread reply)"),
  discussion_id: noteEmojiDiscussionField,
});

export const ListWorkItemEmojiReactionsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
});

export const ListWorkItemNoteEmojiReactionsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  note_id: z
    .string()
    .describe(
      "The GraphQL GID of the note (e.g. 'gid://gitlab/Note/123' from list_work_item_notes)"
    ),
});

// --- Resource event schemas (issue label and state history) ---

// See https://docs.gitlab.com/api/resource_label_events/ and https://docs.gitlab.com/api/resource_state_events/
export const ListIssueLabelEventsSchema = ProjectParamsSchema.extend({
  issue_iid: z.coerce.string().describe("The IID of an issue"),
}).merge(PaginationOptionsSchema);

export const ListIssueStateEventsSchema = ListIssueLabelEventsSchema;

const GitLabResourceEventUserSchema = z.object({ username: z.string() }).nullable().optional();

export const GitLabResourceLabelEventSchema = z.object({
  created_at: z.string(),
  action: z.string(), // "add" or "remove"
  user: GitLabResourceEventUserSchema,
  // GitLab returns null for a label that was deleted since the event.
  label: z.object({ name: z.string() }).nullable().optional(),
});

export const GitLabResourceStateEventSchema = z.object({
  created_at: z.string(),
  state: z.string(),
  user: GitLabResourceEventUserSchema,
});

// --- Incident Timeline Event schemas ---

export const GetTimelineEventsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  incident_iid: z.coerce.number().describe("The internal ID (IID) of the incident"),
});

export const CreateTimelineEventSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  incident_iid: z.coerce.number().describe("The internal ID (IID) of the incident"),
  note: z.string().describe("Description of the timeline event (Markdown supported)"),
  occurred_at: z
    .string()
    .describe("When the event occurred in ISO 8601 format (e.g. '2026-03-15T09:00:00.000Z')"),
  tag_names: z
    .array(
      z.enum([
        "Start time",
        "End time",
        "Impact detected",
        "Response initiated",
        "Impact mitigated",
        "Cause identified",
      ])
    )
    .optional()
    .describe(
      "Timeline event tags to attach. Available: 'Start time', 'End time', 'Impact detected', 'Response initiated', 'Impact mitigated', 'Cause identified'."
    ),
});

// --- Webhook schemas ---

function hasExactlyOneWebhookScope(data: { project_id?: string; group_id?: string }): boolean {
  const hasProject = Boolean(data.project_id);
  const hasGroup = Boolean(data.group_id);
  return (hasProject || hasGroup) && !(hasProject && hasGroup);
}

const EXACTLY_ONE_WEBHOOK_SCOPE = {
  message: "Provide exactly one of project_id or group_id",
};

export const ListWebhooksSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Provide either project_id or group_id, not both."),
    group_id: z.coerce
      .string()
      .optional()
      .describe("Group ID or URL-encoded path. Provide either project_id or group_id, not both."),
  })
  .merge(PaginationOptionsSchema)
  .refine(hasExactlyOneWebhookScope, EXACTLY_ONE_WEBHOOK_SCOPE);

export const ListWebhookEventsSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Provide either project_id or group_id, not both."),
    group_id: z.coerce
      .string()
      .optional()
      .describe("Group ID or URL-encoded path. Provide either project_id or group_id, not both."),
    hook_id: z.coerce.number().describe("ID of the webhook"),
    status: z
      .union([z.coerce.number(), z.string()])
      .optional()
      .describe(
        "Filter by response status code (e.g. 200, 500) or category: successful, client_failure, server_failure"
      ),
    summary: coerceBooleanString
      .optional()
      .describe(
        "If true, return only summary fields (id, url, trigger, response_status, execution_duration) without full request/response payloads. Recommended for overview queries to avoid huge responses."
      ),
    per_page: z.number().max(20).optional().default(20).describe("Number of events per page"),
    page: z.coerce.number().optional().describe("Page number for pagination"),
  })
  .refine(hasExactlyOneWebhookScope, EXACTLY_ONE_WEBHOOK_SCOPE);

export const GetWebhookEventSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Provide either project_id or group_id, not both."),
    group_id: z.coerce
      .string()
      .optional()
      .describe("Group ID or URL-encoded path. Provide either project_id or group_id, not both."),
    hook_id: z.coerce.number().describe("ID of the webhook"),
    event_id: z.coerce.number().describe("ID of the webhook event to retrieve"),
    page: z
      .number()
      .optional()
      .describe(
        "If known, the page where the event is located (from list_webhook_events). Skips auto-pagination and fetches only this page."
      ),
  })
  .refine(hasExactlyOneWebhookScope, EXACTLY_ONE_WEBHOOK_SCOPE);

const WebhookCustomHeaderSchema = z.object({
  key: z.string().min(1).describe("Custom header name"),
  value: z.string().describe("Custom header value"),
});

const WebhookMutationFields = {
  url: z.string().url().describe("Webhook destination URL"),
  name: z.string().optional().describe("Display name for the webhook"),
  description: z.string().optional().describe("Description of the webhook"),
  token: z
    .string()
    .optional()
    .describe("Secret token to validate received payloads. Not returned by GitLab in responses."),
  signing_token: z
    .string()
    .optional()
    .describe(
      "HMAC signing token in whsec_<base64> form, where the Base64 suffix encodes a 32-byte key. Used for the webhook-signature header. Not returned by GitLab in responses."
    ),
  enable_ssl_verification: z
    .boolean()
    .optional()
    .describe("Verify SSL when delivering the webhook"),
  push_events: z.boolean().optional().describe("Trigger on push events"),
  push_events_branch_filter: z
    .string()
    .optional()
    .describe("Only trigger push events for matching branches"),
  branch_filter_strategy: z
    .enum(["wildcard", "regex", "all_branches"])
    .optional()
    .describe("How push_events_branch_filter is interpreted"),
  issues_events: z.boolean().optional().describe("Trigger on issue events"),
  confidential_issues_events: z
    .boolean()
    .optional()
    .describe("Trigger on confidential issue events"),
  merge_requests_events: z.boolean().optional().describe("Trigger on merge request events"),
  tag_push_events: z.boolean().optional().describe("Trigger on tag push events"),
  note_events: z.boolean().optional().describe("Trigger on note/comment events"),
  confidential_note_events: z
    .boolean()
    .optional()
    .describe("Trigger on confidential note events"),
  job_events: z.boolean().optional().describe("Trigger on job events"),
  pipeline_events: z.boolean().optional().describe("Trigger on pipeline events"),
  wiki_page_events: z.boolean().optional().describe("Trigger on wiki page events"),
  deployment_events: z.boolean().optional().describe("Trigger on deployment events"),
  feature_flag_events: z.boolean().optional().describe("Trigger on feature flag events"),
  releases_events: z.boolean().optional().describe("Trigger on release events"),
  milestone_events: z.boolean().optional().describe("Trigger on milestone events"),
  resource_access_token_events: z
    .boolean()
    .optional()
    .describe("Trigger on access token expiry events"),
  resource_deploy_token_events: z
    .boolean()
    .optional()
    .describe("Trigger on project deploy token expiry events (project webhooks)"),
  member_events: z.boolean().optional().describe("Trigger on member events (group webhooks)"),
  project_events: z.boolean().optional().describe("Trigger on project events (group webhooks)"),
  subgroup_events: z.boolean().optional().describe("Trigger on subgroup events (group webhooks)"),
  custom_webhook_template: z
    .string()
    .optional()
    .describe("Custom JSON payload template for the webhook"),
  custom_headers: z
    .array(WebhookCustomHeaderSchema)
    .optional()
    .describe("Custom HTTP headers sent with the webhook. Each item has key and value strings."),
};

export const CreateWebhookSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Provide either project_id or group_id, not both."),
    group_id: z.coerce
      .string()
      .optional()
      .describe("Group ID or URL-encoded path. Provide either project_id or group_id, not both."),
    ...WebhookMutationFields,
  })
  .refine(hasExactlyOneWebhookScope, EXACTLY_ONE_WEBHOOK_SCOPE);

export const UpdateWebhookSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Provide either project_id or group_id, not both."),
    group_id: z.coerce
      .string()
      .optional()
      .describe("Group ID or URL-encoded path. Provide either project_id or group_id, not both."),
    hook_id: z.coerce.number().describe("ID of the webhook to update"),
    ...WebhookMutationFields,
  })
  .refine(hasExactlyOneWebhookScope, EXACTLY_ONE_WEBHOOK_SCOPE);

export const DeleteWebhookSchema = z
  .object({
    project_id: z.coerce
      .string()
      .optional()
      .describe("Project ID or URL-encoded path. Provide either project_id or group_id, not both."),
    group_id: z.coerce
      .string()
      .optional()
      .describe("Group ID or URL-encoded path. Provide either project_id or group_id, not both."),
    hook_id: z.coerce.number().describe("ID of the webhook to delete"),
  })
  .refine(hasExactlyOneWebhookScope, EXACTLY_ONE_WEBHOOK_SCOPE);

// Search code types
export type GitLabSearchBlobResult = z.infer<typeof GitLabSearchBlobResultSchema>;
export type SearchCodeOptions = z.infer<typeof SearchCodeSchema>;
export type SearchProjectCodeOptions = z.infer<typeof SearchProjectCodeSchema>;
export type SearchGroupCodeOptions = z.infer<typeof SearchGroupCodeSchema>;

export const HealthCheckSchema = z.object({});

// --- CI/CD Variable types ---
export const GitLabCiVariableSchema = z.object({
  variable_type: z.enum(["env_var", "file"]).optional(),
  key: z.string(),
  value: z.string().nullable(),
  protected: z.boolean().optional(),
  masked: z.boolean().optional(),
  hidden: z.boolean().optional(),
  raw: z.boolean().optional(),
  environment_scope: z.string().optional(),
  description: z.string().nullable().optional(),
});
export type GitLabCiVariable = z.infer<typeof GitLabCiVariableSchema>;

const ciVariableFields = {
  key: z.string().describe("The key of the variable (must match /[a-zA-Z0-9_]+/)"),
  value: z.string().describe("The value of the variable"),
  variable_type: z
    .enum(["env_var", "file"])
    .optional()
    .describe("The type of variable: 'env_var' (default) or 'file'"),
  protected: z
    .boolean()
    .optional()
    .describe("Whether the variable is only available on protected branches/tags"),
  masked: z.boolean().optional().describe("Whether the variable value is masked in job logs"),
  raw: z
    .boolean()
    .optional()
    .describe("Whether the variable is not expanded (treated as raw string)"),
  environment_scope: z
    .string()
    .optional()
    .describe("Environment scope (e.g. '*', 'production'). Default: '*'"),
  description: z.string().optional().describe("Description of the variable"),
};

export const ListProjectVariablesSchema = z
  .object({
    project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
    filter: z
      .object({ environment_scope: z.string() })
      .optional()
      .describe("Filter by environment scope (e.g. '*', 'production')"),
  })
  .merge(PaginationOptionsSchema);

export const GetProjectVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  key: z.string().describe("The key of the variable"),
  filter: z
    .object({ environment_scope: z.string() })
    .optional()
    .describe("Filter by environment scope"),
});

export const CreateProjectVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  ...ciVariableFields,
});

export const UpdateProjectVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  key: z.string().describe("The key of the variable to update"),
  value: z.string().describe("The new value of the variable"),
  variable_type: z.enum(["env_var", "file"]).optional().describe("The type of variable"),
  protected: z.boolean().optional().describe("Whether the variable is protected"),
  masked: z.boolean().optional().describe("Whether the variable value is masked in job logs"),
  raw: z.boolean().optional().describe("Whether the variable is not expanded"),
  environment_scope: z
    .string()
    .optional()
    .describe(
      "New environment scope to assign to the variable (renames the scope, e.g. '*', 'production'). Use filter.environment_scope to identify which variable to update when multiple share the same key."
    ),
  description: z.string().optional().describe("Description of the variable"),
  filter: z
    .object({ environment_scope: z.string() })
    .optional()
    .describe(
      "Identifies which variable to update when multiple variables share the same key across different environment scopes"
    ),
});

export const DeleteProjectVariableSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  key: z.string().describe("The key of the variable to delete"),
  filter: z
    .object({ environment_scope: z.string() })
    .optional()
    .describe(
      "Filter by environment scope to disambiguate when multiple variables share the same key"
    ),
});

export const ListGroupVariablesSchema = z
  .object({
    group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
    filter: z
      .object({ environment_scope: z.string() })
      .optional()
      .describe("Filter by environment scope (e.g. '*', 'production')"),
  })
  .merge(PaginationOptionsSchema);

export const GetGroupVariableSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  key: z.string().describe("The key of the variable"),
  filter: z
    .object({ environment_scope: z.string() })
    .optional()
    .describe("Filter by environment scope"),
});

export const CreateGroupVariableSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  ...ciVariableFields,
});

export const UpdateGroupVariableSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  key: z.string().describe("The key of the variable to update"),
  value: z.string().describe("The new value of the variable"),
  variable_type: z.enum(["env_var", "file"]).optional().describe("The type of variable"),
  protected: z.boolean().optional().describe("Whether the variable is protected"),
  masked: z.boolean().optional().describe("Whether the variable value is masked in job logs"),
  raw: z.boolean().optional().describe("Whether the variable is not expanded"),
  environment_scope: z
    .string()
    .optional()
    .describe(
      "New environment scope to assign to the variable (renames the scope, e.g. '*', 'production'). Use filter.environment_scope to identify which variable to update when multiple share the same key."
    ),
  description: z.string().optional().describe("Description of the variable"),
  filter: z
    .object({ environment_scope: z.string() })
    .optional()
    .describe(
      "Identifies which variable to update when multiple variables share the same key across different environment scopes"
    ),
});

export const DeleteGroupVariableSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  key: z.string().describe("The key of the variable to delete"),
  filter: z
    .object({ environment_scope: z.string() })
    .optional()
    .describe(
      "Filter by environment scope to disambiguate when multiple variables share the same key"
    ),
});

// --- Dependency Proxy types ---
export const GitLabDependencyProxySchema = z.object({
  enabled: z.boolean(),
  blob_count: z.number().nullable().optional(),
  total_size: z.string().nullable().optional(),
  image_prefix: z.string().nullable().optional(),
  ttl_policy: z
    .object({
      enabled: z.boolean(),
      ttl: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
});
export type GitLabDependencyProxy = z.infer<typeof GitLabDependencyProxySchema>;

export const GitLabDependencyProxyBlobSchema = z.object({
  file_name: z.string(),
  size: z.string(),
  created_at: z.string().nullable().optional(),
});
export type GitLabDependencyProxyBlob = z.infer<typeof GitLabDependencyProxyBlobSchema>;

export const GetDependencyProxySettingsSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
});

export const UpdateDependencyProxySettingsSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  enabled: z.boolean().optional().describe("Enable or disable the dependency proxy"),
  identity: z
    .string()
    .optional()
    .describe("Proxy username for authenticated Docker Hub pulls (Premium/Ultimate)"),
  secret: z.string().optional().describe("Proxy password / access token for authenticated pulls"),
});

export const ListDependencyProxyBlobsSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
  first: z.number().int().optional().describe("Number of blobs to return (default: 20)"),
  after: z
    .string()
    .optional()
    .describe("Cursor for pagination (from previous response pageInfo.endCursor)"),
});

export const PurgeDependencyProxyCacheSchema = z.object({
  group_id: z.coerce.string().describe("Group ID or URL-encoded path"),
});

// --- Vulnerability schemas ---

// Schema for listing project vulnerabilities with optional filters (GraphQL-backed)
export const ListProjectVulnerabilitiesSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  state: z
    .enum(["detected", "confirmed", "resolved", "dismissed"])
    .optional()
    .describe("Filter by vulnerability state"),
  severity: z
    .enum(["critical", "high", "medium", "low", "info", "unknown"])
    .optional()
    .describe("Filter by severity level"),
  report_type: z
    .enum([
      "sast",
      "dast",
      "dependency_scanning",
      "container_scanning",
      "secret_detection",
      "coverage_fuzzing",
      "api_fuzzing",
      "cluster_image_scanning",
      "generic",
    ])
    .optional()
    .describe("Filter by scan/report type (e.g. secret_detection, sast, dast)"),
  first: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Number of vulnerabilities to return (max: 100, default: 20)"),
  after: z
    .string()
    .optional()
    .describe("Cursor for pagination; use the endCursor from a previous response"),
});

// Schema for getting a single vulnerability by ID
export const GetVulnerabilitySchema = z.object({
  vulnerability_id: z.coerce
    .string()
    .describe("The vulnerability ID (numeric or GraphQL global ID)"),
});

// Schema for dismissing a vulnerability with required reason and optional comment
export const DismissVulnerabilitySchema = z.object({
  vulnerability_id: z.coerce
    .string()
    .describe("The ID of the vulnerability to dismiss (numeric or GraphQL global ID)"),
  reason: z
    .enum([
      "acceptable_risk",
      "false_positive",
      "used_in_tests",
      "mitigating_control",
      "not_applicable",
    ])
    .describe("Reason for dismissal"),
  comment: z.string().optional().describe("Optional comment explaining the dismissal"),
});

// Schema for confirming a vulnerability with optional comment
export const ConfirmVulnerabilitySchema = z.object({
  vulnerability_id: z.coerce
    .string()
    .describe("The ID of the vulnerability to confirm (numeric or GraphQL global ID)"),
  comment: z.string().optional().describe("Optional comment explaining the confirmation"),
});

// --- GitLab Orbit (knowledge graph) ---
// Query the Orbit property graph: groups, projects, MRs, pipelines, issues,
// vulnerabilities, and source code indexed as one queryable graph.
// Requires Premium/Ultimate; Beta; query calls consume GitLab credits.
export const OrbitQuerySchema = z.object({
  query: z
    .record(z.string(), z.unknown())
    .describe(
      "GitLab Orbit query DSL object (see the Orbit query-language reference for node/edge types and operators)"
    ),
  format: z
    .enum(["raw", "llm"])
    .optional()
    .default("llm")
    .describe(
      "Response format: 'raw' for structured JSON, 'llm' for compact agent-optimized text (default)"
    ),
});

// Schema for fetching the current Orbit graph schema (node/edge types)
export const OrbitSchemaSchema = z.object({});

// Schema for checking Orbit indexing status
export const OrbitStatusSchema = z.object({});

// Schema for listing the MCP tool definitions Orbit exposes
export const OrbitToolsSchema = z.object({});
