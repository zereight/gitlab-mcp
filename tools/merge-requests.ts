/**
 * Merge request tools: create, read, update, list, merge, approve, rebase, and conflicts,
 * with the GitLab API helpers only they call. Diffs are in merge-request-diffs.ts and
 * notes in discussions.ts.
 */

import { URL } from "node:url";
import { z } from "zod";
import {
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import { ENABLE_STRICT_PROJECT_SCOPE } from "../config.js";
import {
  ApproveMergeRequestSchema,
  CreateMergeRequestOptionsSchema,
  CreateMergeRequestSchema,
  DeleteMergeRequestBlockSchema,
  GetMergeRequestApprovalStateSchema,
  GetMergeRequestConflictsSchema,
  GetMergeRequestSchema,
  type GitLabMergeRequest,
  type GitLabMergeRequestApprovalState,
  GitLabMergeRequestApprovalStateSchema,
  type GitLabMergeRequestPipeline,
  GitLabMergeRequestPipelineSchema,
  GitLabMergeRequestSchema,
  ListGroupMergeRequestsSchema,
  type ListMergeRequestPipelinesOptions,
  ListMergeRequestPipelinesSchema,
  ListMergeRequestsSchema,
  MergeMergeRequestSchema,
  RebaseMergeRequestSchema,
  UnapproveMergeRequestSchema,
  UpdateMergeRequestSchema,
} from "../schemas.js";
import { PROJECT_NOT_FOUND_HINT, withRecoveryHint } from "../utils/error-hints.js";
import { estimateMergeCommitCount } from "../utils/helpers.js";
import {
  applyCreateMergeRequestDraftTitle,
  applyUpdateMergeRequestDraftTitle,
} from "../utils/merge-request-draft.js";
import { fetchStatusBeforeDeadline } from "../utils/poll-deadline.js";
import { redactUrlSecretsInErrorMessage } from "../utils/redact-url.js";
import {
  appendFilterParams,
  cleanMutuallyExclusiveIdUsernameOptions,
  dropBlankArrayEntries,
  isBlankFilterValue,
  LIST_MERGE_REQUESTS_ID_USERNAME_PAIRS,
} from "../utils/tool-args.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";
import { listDeployments } from "./deployments.js";
import {
  executeGraphQL,
  getEffectiveProjectId,
  GitLabApiError,
  handleGitLabError,
  rejectIfStrictProjectScope,
  resolveProjectFullPath,
} from "./gitlab-request.js";
import {
  addMergeRequestBlockedBy,
  deleteMergeRequestBlock,
  getMergeRequestDependencies,
  withDependencyErrors,
} from "./merge-request-dependencies.js";
import {
  getUniqueApprovalUsers,
  type GitLabMergeRequestWithDeploymentSummary,
  inferMergeRequestApproved,
  MERGE_REQUEST_DEPLOYMENT_SUMMARY_LIMIT,
  parseApprovalsResponse,
  sortDeploymentsByCreatedAtDesc,
  toMergeRequestDeploymentSummaryRecord,
} from "./merge-request-summary.js";

export const MERGE_REQUEST_IDENTIFIER_REQUIRED =
  "Either merge_request_iid or source_branch must be provided";

/**
 * Serialize merge request list filters onto a URL, honouring GitLab's per-parameter array forms
 */
function appendMergeRequestFilters(url: URL, options: Record<string, unknown>): void {
  Object.entries(options).forEach(([key, value]) => {
    // Drop blank entries inside arrays so ["", "bug"] behaves like the scalar guard below
    const normalized = dropBlankArrayEntries(value);

    if (isBlankFilterValue(normalized)) {
      return;
    }

    if (key === "labels" && Array.isArray(normalized)) {
      url.searchParams.append(key, normalized.join(","));
    } else if (key === "approved_by_usernames" && Array.isArray(normalized)) {
      // GitLab expects array-bracket form: approved_by_usernames[]=alice&approved_by_usernames[]=bob
      for (const v of normalized) {
        url.searchParams.append(`${key}[]`, String(v));
      }
    } else {
      url.searchParams.append(key, String(normalized));
    }
  });
}

/**
 * List merge requests globally or for a specific GitLab project
 *
 * @param {string} [projectId] - The ID or URL-encoded path of the project.
 *                               If omitted, lists MRs assigned to the authenticated user by default.
 * @param {Object} options - Optional filtering parameters
 * @returns {Promise<GitLabMergeRequest[]>} List of merge requests
 */
async function listMergeRequests(
  projectId?: string,
  options: Omit<z.infer<typeof ListMergeRequestsSchema>, "project_id"> = {}
): Promise<GitLabMergeRequest[]> {
  const decodedProjectId = projectId ? decodeURIComponent(projectId) : "";
  let url: URL;
  if (
    decodedProjectId ||
    (ENABLE_STRICT_PROJECT_SCOPE && getEffectiveAllowedProjectIds().length > 0)
  ) {
    // In strict scope, never fall back to the instance-wide endpoint;
    // resolve the default project (or fail for a multi-project allowlist)
    const effectiveProjectId = getEffectiveProjectId(decodedProjectId);
    url = new URL(
      `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/merge_requests`
    );
  } else {
    url = new URL(`${getEffectiveApiUrl()}/merge_requests`);
  }

  appendMergeRequestFilters(url, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabMergeRequestSchema).parse(data);
}

/**
 * List merge requests across every project of a GitLab group and its subgroups
 *
 * @param {string} groupId - The ID or URL-encoded path of the group
 * @param {Object} options - Optional filtering parameters
 * @returns {Promise<GitLabMergeRequest[]>} List of merge requests
 */
async function listGroupMergeRequests(
  groupId: string,
  options: Omit<z.infer<typeof ListGroupMergeRequestsSchema>, "group_id"> = {}
): Promise<GitLabMergeRequest[]> {
  const decodedGroupId = decodeURIComponent(groupId);
  const url = new URL(
    `${getEffectiveApiUrl()}/groups/${encodeGitLabPathSegment(decodedGroupId)}/merge_requests`
  );

  appendMergeRequestFilters(url, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabMergeRequestSchema).parse(data);
}

/**
 * Create a new merge request in a GitLab project
 * 병합 요청 생성
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {z.infer<typeof CreateMergeRequestOptionsSchema>} options - Merge request creation options
 * @returns {Promise<GitLabMergeRequest>} The created merge request
 */
async function createMergeRequest(
  projectId: string,
  options: z.infer<typeof CreateMergeRequestOptionsSchema>
): Promise<GitLabMergeRequest> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests`
  );
  // A cross-project target is subject to the same allowlist as the source project.
  const targetProjectId = options.target_project_id
    ? getEffectiveProjectId(decodeURIComponent(options.target_project_id))
    : undefined;

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({
      title: applyCreateMergeRequestDraftTitle(options.title, options.draft),
      description: options.description,
      source_branch: options.source_branch,
      target_branch: options.target_branch,
      target_project_id: targetProjectId,
      assignee_ids: options.assignee_ids,
      reviewer_ids: options.reviewer_ids,
      labels: options.labels?.join(","),
      allow_collaboration: options.allow_collaboration,
      remove_source_branch: options.remove_source_branch,
      squash: options.squash,
    }),
  });

  if (response.status === 400) {
    const errorBody = await response.text();
    throw new GitLabApiError(`Invalid request: ${errorBody}`, response);
  }

  if (!response.ok) {
    const errorBody = await response.text();
    throw new GitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      response
    );
  }

  const data = await response.json();
  return GitLabMergeRequestSchema.parse(data);
}

/**
 * Get merge request details
 * MR 조회 함수 (Function to retrieve merge request)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request (Optional)
 * @param {string} [branchName] - The name of the branch to search for merge request by branch name (Optional)
 * @returns {Promise<GitLabMergeRequest>} The merge request details
 */
export async function getMergeRequest(
  projectId: string,
  mergeRequestIid?: number | string,
  branchName?: string
): Promise<GitLabMergeRequest> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  let url: URL;

  if (mergeRequestIid) {
    url = new URL(
      `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
        getEffectiveProjectId(projectId)
      )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}`
    );
    url.searchParams.append("include_diverged_commits_count", "true");
  } else if (branchName) {
    url = new URL(
      `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
        getEffectiveProjectId(projectId)
      )}/merge_requests?source_branch=${encodeURIComponent(branchName)}`
    );
  } else {
    throw new ToolInputError(MERGE_REQUEST_IDENTIFIER_REQUIRED);
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);

  const data = await response.json();

  if (!mergeRequestIid && branchName && Array.isArray(data) && data.length === 0) {
    throw new ToolInputError(
      withRecoveryHint(
        "No merge request found for source_branch",
        "check source_branch or use list_merge_requests to search for matching merge requests."
      )
    );
  }

  // If response is an array (Comes from branchName search), return the first item if exist
  if (Array.isArray(data) && data.length > 0) {
    const mergeRequest = GitLabMergeRequestSchema.parse(data[0]);
    return getMergeRequest(projectId, mergeRequest.iid, undefined);
  }

  return GitLabMergeRequestSchema.parse(data);
}

async function getMergeRequestSourceCommitCount(
  projectId: string,
  mergeRequestIid: string
): Promise<number> {
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/commits`
  );
  url.searchParams.append("per_page", "100");

  let totalCount = 0;
  let page = 1;

  while (true) {
    url.searchParams.set("page", String(page));
    const response = await fetch(url.toString(), {
      ...getFetchConfig(),
    });
    await handleGitLabError(response);

    const data = await response.json();
    if (!Array.isArray(data)) {
      throw new Error("Unexpected merge request commits response format");
    }

    totalCount += data.length;

    const nextPage = response.headers.get("x-next-page");
    if (!nextPage) {
      break;
    }

    page = Number.parseInt(nextPage, 10);
    if (Number.isNaN(page) || page <= 0) {
      break;
    }
  }

  return totalCount;
}

async function listMergeRequestPipelines(
  projectId: string,
  mergeRequestIid: number | string,
  options: Omit<ListMergeRequestPipelinesOptions, "project_id" | "merge_request_iid"> = {}
): Promise<GitLabMergeRequestPipeline[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/pipelines`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabMergeRequestPipelineSchema).parse(data);
}

async function getProjectMergeMethod(projectId: string): Promise<string | null> {
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}`
  );
  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });
  await handleGitLabError(response);

  const data: unknown = await response.json();
  const mergeMethod = z
    .object({
      merge_method: z.string().nullable().optional(),
    })
    .parse(data).merge_method;

  return typeof mergeMethod === "string" ? mergeMethod : null;
}

async function buildMergeRequestCommitAdditionSummary(
  projectId: string,
  mergeRequest: GitLabMergeRequest
): Promise<GitLabMergeRequestWithDeploymentSummary["commit_addition_summary"]> {
  try {
    const [commitCountResult, mergeMethodResult] = await Promise.allSettled([
      getMergeRequestSourceCommitCount(projectId, mergeRequest.iid),
      getProjectMergeMethod(projectId),
    ]);
    // When both fail, always report the commit error, whichever failed first.
    if (commitCountResult.status === "rejected") throw commitCountResult.reason;
    if (mergeMethodResult.status === "rejected") throw mergeMethodResult.reason;
    const sourceCommitCount = commitCountResult.value;
    const mergeMethod = mergeMethodResult.value;
    const mergeCommitCount = estimateMergeCommitCount(mergeMethod, sourceCommitCount);

    const summary =
      mergeCommitCount === null
        ? null
        : `${sourceCommitCount} commits and ${mergeCommitCount} merge commit${mergeCommitCount === 1 ? "" : "s"} will be added to ${mergeRequest.target_branch}.`;

    return {
      target_branch: mergeRequest.target_branch,
      source_commits_count: sourceCommitCount,
      merge_method: mergeMethod,
      merge_commit_count: mergeCommitCount,
      summary,
    };
  } catch (error) {
    const unavailableReason = redactUrlSecretsInErrorMessage(error);
    return {
      target_branch: mergeRequest.target_branch,
      source_commits_count: null,
      merge_method: null,
      merge_commit_count: null,
      summary: null,
      unavailable_reason: unavailableReason,
    };
  }
}

async function buildMergeRequestApprovalSummary(
  projectId: string,
  mergeRequestIid: string
): Promise<GitLabMergeRequestWithDeploymentSummary["approval_summary"]> {
  try {
    const approvalState = await getMergeRequestApprovalState(projectId, mergeRequestIid);
    const approvedByUsers = approvalState.approved_by || [];
    const approvedByUsernames =
      approvalState.approved_by_usernames || approvedByUsers.map(user => user.username);
    const inferredApproved = inferMergeRequestApproved(approvalState.rules);

    return {
      approved: approvalState.approved ?? inferredApproved,
      user_has_approved: approvalState.user_has_approved ?? null,
      user_can_approve: approvalState.user_can_approve ?? null,
      approved_by: approvedByUsers,
      approved_by_usernames: approvedByUsernames,
      rules_count: approvalState.rules?.length ?? null,
      source_endpoint: approvalState.source_endpoint ?? null,
    };
  } catch (error) {
    const unavailableReason = redactUrlSecretsInErrorMessage(error);
    return {
      approved: null,
      user_has_approved: null,
      user_can_approve: null,
      approved_by: [],
      approved_by_usernames: [],
      rules_count: null,
      source_endpoint: null,
      unavailable_reason: unavailableReason,
    };
  }
}

async function buildMergeRequestDeploymentSummary(
  projectId: string,
  mergeRequest: GitLabMergeRequest
): Promise<GitLabMergeRequestWithDeploymentSummary["deployment_summary"]> {
  const lookupSha = mergeRequest.merge_commit_sha ?? mergeRequest.diff_refs?.head_sha ?? null;

  if (!lookupSha) {
    return {
      lookup_sha: null,
      sort: "created_at_desc",
      limit: MERGE_REQUEST_DEPLOYMENT_SUMMARY_LIMIT,
      total_count: 0,
      returned_count: 0,
      records: [],
    };
  }

  try {
    const deployments = await listDeployments(projectId, {
      sha: lookupSha,
      order_by: "created_at",
      sort: "desc",
      per_page: 100,
    });
    const sortedDeployments = sortDeploymentsByCreatedAtDesc(deployments);
    const records = sortedDeployments
      .slice(0, MERGE_REQUEST_DEPLOYMENT_SUMMARY_LIMIT)
      .map(toMergeRequestDeploymentSummaryRecord);

    return {
      lookup_sha: lookupSha,
      sort: "created_at_desc",
      limit: MERGE_REQUEST_DEPLOYMENT_SUMMARY_LIMIT,
      total_count: sortedDeployments.length,
      returned_count: records.length,
      records,
    };
  } catch (error) {
    const unavailableReason = redactUrlSecretsInErrorMessage(error);

    return {
      lookup_sha: lookupSha,
      sort: "created_at_desc",
      limit: MERGE_REQUEST_DEPLOYMENT_SUMMARY_LIMIT,
      total_count: 0,
      returned_count: 0,
      records: [],
      unavailable_reason: unavailableReason,
    };
  }
}

/**
 * Update a merge request
 * MR 업데이트 함수 (Function to update merge request)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request (Optional)
 * @param {string} branchName - The name of the branch to search for merge request by branch name (Optional)
 * @param {Object} options - The update options
 * @returns {Promise<GitLabMergeRequest>} The updated merge request
 */
async function updateMergeRequest(
  projectId: string,
  options: Omit<
    z.infer<typeof UpdateMergeRequestSchema>,
    "project_id" | "merge_request_iid" | "source_branch"
  >,
  mergeRequestIid?: number | string,
  branchName?: string
): Promise<GitLabMergeRequest> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  if (!mergeRequestIid && !branchName) {
    throw new ToolInputError(MERGE_REQUEST_IDENTIFIER_REQUIRED);
  }

  let existingMergeRequest: GitLabMergeRequest | undefined;
  if (branchName && !mergeRequestIid) {
    existingMergeRequest = await getMergeRequest(projectId, undefined, branchName);
    mergeRequestIid = existingMergeRequest.iid;
  }

  const { draft, ...requestOptions } = options;
  if (draft !== undefined) {
    if (requestOptions.title === undefined) {
      existingMergeRequest ??= await getMergeRequest(projectId, mergeRequestIid);
      requestOptions.title = existingMergeRequest.title;
    }
    requestOptions.title = applyUpdateMergeRequestDraftTitle(requestOptions.title, draft);
  }

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(requestOptions),
  });

  await handleGitLabError(response);
  return GitLabMergeRequestSchema.parse(await response.json());
}

/**
 * Merge a merge request
 * マージリクエストをマージする
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request
 * @param {Object} options - Options for merging the merge request
 * @returns {Promise<GitLabMergeRequest>} The merged merge request
 */
async function mergeMergeRequest(
  projectId: string,
  options: Omit<z.infer<typeof MergeMergeRequestSchema>, "project_id" | "merge_request_iid">,
  mergeRequestIid?: number | string
): Promise<GitLabMergeRequest> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/merge`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(options),
  });

  await handleGitLabError(response);
  return GitLabMergeRequestSchema.parse(await response.json());
}

/**
 * Approve a merge request
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string | number} mergeRequestIid - The internal ID of the merge request
 * @param {string} sha - Optional SHA to approve (for validation that MR hasn't changed)
 * @param {string} approvalPassword - Optional password for approvals requiring re-authentication
 * @returns {Promise<GitLabMergeRequestApprovalState>} The approval state after approving
 */
async function approveMergeRequest(
  projectId: string,
  mergeRequestIid: string | number,
  sha?: string,
  approvalPassword?: string
): Promise<GitLabMergeRequestApprovalState> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/approve`
  );

  const body: Record<string, string> = {};
  if (sha) {
    body.sha = sha;
  }
  if (approvalPassword) {
    body.approval_password = approvalPassword;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(body),
  });

  await handleGitLabError(response);
  return parseApprovalsResponse(await response.json());
}

/**
 * Unapprove a previously approved merge request
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string | number} mergeRequestIid - The internal ID of the merge request
 * @returns {Promise<GitLabMergeRequestApprovalState>} The approval state after unapproving
 */
async function unapproveMergeRequest(
  projectId: string,
  mergeRequestIid: string | number
): Promise<GitLabMergeRequestApprovalState> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/unapprove`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({}),
  });

  await handleGitLabError(response);
  return parseApprovalsResponse(await response.json());
}

/**
 * Enqueue a rebase of the merge request source branch onto its target branch
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string | number} mergeRequestIid - The internal ID of the merge request
 * @param {boolean} skipCi - If true, GitLab does not create a pipeline for the rebased branch
 * @returns {Promise<unknown>} GitLab's enqueue response, `{"rebase_in_progress": true}`
 */
async function rebaseMergeRequest(
  projectId: string,
  mergeRequestIid: string | number,
  skipCi?: boolean
): Promise<unknown> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/rebase`
  );

  const body: Record<string, boolean> = {};
  if (skipCi !== undefined) {
    body.skip_ci = skipCi;
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(body),
  });

  await handleGitLabError(response);
  return response.json();
}

/**
 * Get a merge request with its rebase state, shaped for waitForStatus
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string | number} mergeRequestIid - The internal ID of the merge request
 * @returns {Promise<{status: string, mergeRequest: GitLabMergeRequest}>} `in_progress` or `finished`
 */
async function getMergeRequestRebaseStatus(
  projectId: string,
  mergeRequestIid: string | number,
  signal?: AbortSignal
): Promise<{ status: string; mergeRequest: GitLabMergeRequest }> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}`
  );
  url.searchParams.append("include_rebase_in_progress", "true");

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    signal,
  });

  await handleGitLabError(response);
  const mergeRequest = GitLabMergeRequestSchema.parse(await response.json());
  return {
    status: mergeRequest.rebase_in_progress === false ? "finished" : "in_progress",
    mergeRequest,
  };
}

/**
 * Get the approval state of a merge request
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string | number} mergeRequestIid - The internal ID of the merge request
 * @returns {Promise<GitLabMergeRequestApprovalState>} The approval state
 */
async function getMergeRequestApprovalState(
  projectId: string,
  mergeRequestIid: string | number
): Promise<GitLabMergeRequestApprovalState> {
  projectId = decodeURIComponent(projectId);
  const approvalStateUrl = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/approval_state`
  );

  const approvalStateResponse = await fetch(approvalStateUrl.toString(), {
    ...getFetchConfig(),
    method: "GET",
  });

  // 404 when the endpoint is unavailable; 402/403 when the instance or namespace is
  // not licensed for approval rules, which are a paid-tier feature.
  if (
    approvalStateResponse.status === 404 ||
    approvalStateResponse.status === 402 ||
    approvalStateResponse.status === 403
  ) {
    return getMergeRequestApprovalsFallback(projectId, mergeRequestIid);
  }

  await handleGitLabError(approvalStateResponse);

  const parsedApprovalState = GitLabMergeRequestApprovalStateSchema.parse(
    await approvalStateResponse.json()
  );
  const approvedByUsers = getUniqueApprovalUsers(
    (parsedApprovalState.rules || []).flatMap(rule => rule.approved_by || [])
  );
  const approvedByUsernames = approvedByUsers.map(user => user.username);

  // approval_state only reports approvals attributed to rules, so a project with no
  // approval rules answers 200 with `rules: []` and yields no approvers even when
  // someone has approved. Read /approvals in that case. A non-empty rules array means
  // rules are in use and approval_state is authoritative, so no extra request is made
  // there - including while an MR is still waiting for its first approval.
  if ((parsedApprovalState.rules || []).length === 0) {
    try {
      const viaApprovals = await getMergeRequestApprovalsFallback(projectId, mergeRequestIid);
      if ((viaApprovals.approved_by ?? []).length > 0) {
        return viaApprovals;
      }
    } catch {
      // /approvals unavailable as well - keep the approval_state answer below.
    }
  }

  return {
    ...parsedApprovalState,
    approved_by: approvedByUsers,
    approved_by_usernames: approvedByUsernames,
    source_endpoint: "approval_state",
  };
}

// `conflictStatus` and `conflictFiles` are experimental fields (GitLab 19.4+); an
// instance that lacks them answers with a validation error naming exactly these
// fields, which getMergeRequestConflicts retries without.
const EXPERIMENTAL_CONFLICT_FIELDS = new Set(["conflictStatus", "conflictFiles"]);

function isUnsupportedConflictFieldsError(message: string): boolean {
  const fields = [...message.matchAll(/Field '(\w+)' doesn't exist on type 'MergeRequest'/g)].map(
    match => match[1]
  );
  return fields.length > 0 && fields.every(field => EXPERIMENTAL_CONFLICT_FIELDS.has(field));
}

// `conflictFiles` is a plain list up to GitLab 19.7 and a connection after that. An
// instance with the list rejects the connection's fields on the file type.
function isConflictFilesListError(message: string): boolean {
  return /Field '(?:nodes|pageInfo)' doesn't exist on type 'MergeRequestConflict'/.test(message);
}

const CONFLICT_FILE_FIELDS = "ourPath theirPath content";

const CONFLICT_FILES_PAGE_FIELDS = `nodes { ${CONFLICT_FILE_FIELDS} } pageInfo { hasNextPage endCursor }`;

const MAX_CONFLICT_FILE_PAGES = 50;

type MergeRequestConflictFile = {
  ourPath: string | null;
  theirPath: string | null;
  content: string | null;
};

type MergeRequestConflictFilesPage = {
  nodes: MergeRequestConflictFile[] | null;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
};

type MergeRequestConflictsQueryResult = {
  project: {
    mergeRequest: {
      conflicts: boolean;
      conflictStatus?: string | null;
      conflictFiles?: MergeRequestConflictFile[] | MergeRequestConflictFilesPage | null;
    } | null;
  } | null;
};

/**
 * Get the conflicts of a merge request.
 *
 * There is no REST endpoint for this; GitLab only exposes conflict data over
 * GraphQL. `conflicts` (a boolean) is stable, while `conflictStatus` and
 * `conflictFiles` are experimental (GitLab 19.4+), so instances that lack them
 * are retried with just `conflicts`. Instances where `conflictFiles` is still a
 * list are retried with the list form.
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string | number} mergeRequestIid - The internal ID of the merge request
 * @returns {Promise<Record<string, unknown>>} The merge request conflicts
 */
async function getMergeRequestConflicts(
  projectId: string,
  mergeRequestIid: string | number
): Promise<Record<string, unknown>> {
  const fullPath = await resolveProjectFullPath(projectId);
  const variables = { fullPath, iid: String(mergeRequestIid) };

  const query = (selection: string, after?: string) =>
    executeGraphQL<MergeRequestConflictsQueryResult>(
      `query getMergeRequestConflicts($fullPath: ID!, $iid: String!${after ? ", $after: String" : ""}) {
        project(fullPath: $fullPath) {
          mergeRequest(iid: $iid) {
            ${selection}
          }
        }
      }`,
      after ? { ...variables, after } : variables
    );

  let data: MergeRequestConflictsQueryResult;
  try {
    data = await query(`conflicts conflictStatus conflictFiles { ${CONFLICT_FILES_PAGE_FIELDS} }`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (isConflictFilesListError(message)) {
      data = await query(`conflicts conflictStatus conflictFiles { ${CONFLICT_FILE_FIELDS} }`);
    } else if (isUnsupportedConflictFieldsError(message)) {
      data = await query("conflicts");
    } else {
      throw error;
    }
  }

  if (!data.project) {
    throw new ToolInputError(
      withRecoveryHint(`Project not found or not accessible: ${fullPath}`, PROJECT_NOT_FOUND_HINT)
    );
  }
  if (!data.project.mergeRequest) {
    throw new ToolInputError(
      withRecoveryHint(
        `Merge request !${mergeRequestIid} not found in project ${fullPath}`,
        "check merge_request_iid (the !number shown in GitLab, not the global ID)."
      )
    );
  }

  const { conflicts, conflictStatus, conflictFiles } = data.project.mergeRequest;
  const result: Record<string, unknown> = { has_conflicts: conflicts };
  if (conflictStatus !== undefined) {
    result.conflict_status = conflictStatus;
  }
  if (conflictFiles && !Array.isArray(conflictFiles)) {
    const files = [...(conflictFiles.nodes ?? [])];
    let pageInfo = conflictFiles.pageInfo;
    const seenCursors = new Set<string>();
    let pagesRead = 1;
    while (pageInfo?.hasNextPage && pageInfo.endCursor) {
      if (seenCursors.has(pageInfo.endCursor)) {
        throw new Error(
          `GitLab repeated cursor while paging conflict files after the first ${files.length}. The list is incomplete.`
        );
      }
      if (pagesRead >= MAX_CONFLICT_FILE_PAGES) {
        throw new Error(
          `Conflict files exceeded the ${MAX_CONFLICT_FILE_PAGES}-page limit after ${files.length} files. The list is incomplete.`
        );
      }
      seenCursors.add(pageInfo.endCursor);
      pagesRead += 1;
      const next = await query(
        `conflicts conflictFiles(after: $after) { ${CONFLICT_FILES_PAGE_FIELDS} }`,
        pageInfo.endCursor
      );
      const page = next.project?.mergeRequest?.conflictFiles;
      if (!page || Array.isArray(page)) {
        throw new Error(
          `GitLab returned no conflict files after the first ${files.length}. The list is incomplete, try again.`
        );
      }
      files.push(...(page.nodes ?? []));
      pageInfo = page.pageInfo;
    }
    if (pageInfo?.hasNextPage) {
      throw new Error(
        `GitLab returned no cursor for the conflict files after the first ${files.length}. The list is incomplete.`
      );
    }
    result.conflict_files = files;
  } else if (conflictFiles !== undefined) {
    result.conflict_files = conflictFiles;
  }
  return result;
}

async function getMergeRequestApprovalsFallback(
  projectId: string,
  mergeRequestIid: string | number
): Promise<GitLabMergeRequestApprovalState> {
  const approvalsUrl = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/approvals`
  );

  const approvalsResponse = await fetch(approvalsUrl.toString(), {
    ...getFetchConfig(),
    method: "GET",
  });

  await handleGitLabError(approvalsResponse);
  return parseApprovalsResponse(await approvalsResponse.json());
}

const TERMINAL_REBASE_STATUSES = new Set(["finished"]);

// GitLab accepts PUT .../rebase before Sidekiq starts the job. Until then, GET
// with include_rebase_in_progress can still say rebase_in_progress=false and return
// the pre-rebase sha (gitlab-org/gitlab-foss#57481). Recheck that snapshot a few
// times, capped so the default 5s poll interval cannot stretch this into 15s.
const REBASE_UNCHANGED_HEAD_RECHECK_LIMIT = 3;

const REBASE_UNCHANGED_HEAD_RECHECK_INTERVAL_CAP_MS = 1000;

function rebaseHeadMoved(previous: GitLabMergeRequest, current: GitLabMergeRequest): boolean {
  return current.sha !== previous.sha;
}

function rebaseFailureExplained(
  previous: GitLabMergeRequest,
  current: GitLabMergeRequest
): boolean {
  const mergeError = current.merge_error;
  if (typeof mergeError !== "string" || mergeError.length === 0) {
    return false;
  }
  return mergeError !== previous.merge_error;
}

function delayForRebasePoll(delayMs: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, delayMs);
  });
}

async function getMergeRequestRebaseStatusBeforeDeadline(
  projectId: string,
  mergeRequestIid: string | number,
  deadline: number
): Promise<{ status: string; mergeRequest: GitLabMergeRequest }> {
  return fetchStatusBeforeDeadline(
    signal => getMergeRequestRebaseStatus(projectId, mergeRequestIid, signal),
    deadline
  );
}

/**
 * Poll until a rebase finishes, without trusting a finished snapshot that still
 * has the pre-rebase sha and no new merge_error. A later rebase_in_progress true
 * means the job did start, so wait for that terminal status as usual. Rechecks
 * share the caller's timeout and never add time beyond it.
 */
async function waitForMergeRequestRebase(
  projectId: string,
  mergeRequestIid: string | number,
  previous: GitLabMergeRequest,
  timeoutSeconds = 300,
  pollIntervalSeconds = 5
): Promise<GitLabMergeRequest> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  let snapshot = await getMergeRequestRebaseStatusBeforeDeadline(
    projectId,
    mergeRequestIid,
    deadline
  );
  let rechecksRemaining = REBASE_UNCHANGED_HEAD_RECHECK_LIMIT;

  while (true) {
    if (!TERMINAL_REBASE_STATUSES.has(snapshot.status)) {
      rechecksRemaining = 0;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        break;
      }
      await delayForRebasePoll(Math.min(pollIntervalSeconds * 1000, remaining));
      snapshot = await getMergeRequestRebaseStatusBeforeDeadline(
        projectId,
        mergeRequestIid,
        deadline
      );
      continue;
    }

    const mergeRequest = snapshot.mergeRequest;
    if (rebaseHeadMoved(previous, mergeRequest) || rebaseFailureExplained(previous, mergeRequest)) {
      return mergeRequest;
    }
    if (rechecksRemaining <= 0) {
      return mergeRequest;
    }

    const remaining = deadline - Date.now();
    const delay = Math.min(
      pollIntervalSeconds * 1000,
      REBASE_UNCHANGED_HEAD_RECHECK_INTERVAL_CAP_MS,
      remaining
    );
    // The next poll has to land inside the timeout. If one full backoff does not fit, stop.
    if (remaining <= 0 || delay >= remaining) {
      return mergeRequest;
    }

    rechecksRemaining -= 1;
    await delayForRebasePoll(delay);
    snapshot = await getMergeRequestRebaseStatusBeforeDeadline(
      projectId,
      mergeRequestIid,
      deadline
    );
  }

  throw new Error(`Timed out waiting for terminal status; last status: ${snapshot.status}`);
}

export async function handleMergeRequestToolCall(params: { name: string; arguments: unknown }) {
  switch (params.name) {
    case "create_merge_request": {
      const args = CreateMergeRequestSchema.parse(params.arguments);
      const { project_id, blocked_by, ...options } = args;
      const mergeRequest = await createMergeRequest(project_id, options);
      if (!blocked_by?.length) {
        return {
          content: [{ type: "text", text: JSON.stringify(mergeRequest) }],
        };
      }
      // With target_project_id the MR lives in the target project. The caller's id (not
      // GitLab's numeric one) keeps a path-based allowlist matching. `||` matches
      // createMergeRequest, which treats an empty target_project_id as absent.
      const dependencyErrors = await addMergeRequestBlockedBy(
        options.target_project_id || project_id,
        mergeRequest.iid,
        blocked_by
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(withDependencyErrors(mergeRequest, dependencyErrors)),
          },
        ],
      };
    }

    case "delete_merge_request_block": {
      const args = DeleteMergeRequestBlockSchema.parse(params.arguments);
      await deleteMergeRequestBlock(args.project_id, args.merge_request_iid, args.block_id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "success",
              message: "Merge request dependency deleted successfully",
            }),
          },
        ],
      };
    }

    case "get_merge_request": {
      const args = GetMergeRequestSchema.parse(params.arguments);
      const mergeRequest = await getMergeRequest(
        args.project_id,
        args.merge_request_iid,
        args.source_branch
      );
      // Opt-in like include_summaries: the keys are present only when asked for.
      const dependencies = args.include_dependencies
        ? await getMergeRequestDependencies(args.project_id, mergeRequest.iid)
        : {};
      if (!args.include_summaries) {
        return {
          content: [{ type: "text", text: JSON.stringify({ ...mergeRequest, ...dependencies }) }],
        };
      }
      // Each builder reports its own failure in its summary, so none of these rejects.
      const [deploymentSummary, commitAdditionSummary, approvalSummary] = await Promise.all([
        buildMergeRequestDeploymentSummary(args.project_id, mergeRequest),
        buildMergeRequestCommitAdditionSummary(args.project_id, mergeRequest),
        buildMergeRequestApprovalSummary(args.project_id, mergeRequest.iid),
      ]);
      const mergeRequestWithDeploymentSummary: GitLabMergeRequestWithDeploymentSummary = {
        ...mergeRequest,
        ...dependencies,
        deployment_summary: deploymentSummary,
        commit_addition_summary: commitAdditionSummary,
        approval_summary: approvalSummary,
      };
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(mergeRequestWithDeploymentSummary),
          },
        ],
      };
    }

    case "list_merge_request_pipelines": {
      const args = ListMergeRequestPipelinesSchema.parse(params.arguments);
      const { project_id, merge_request_iid, ...options } = args;
      const pipelines = await listMergeRequestPipelines(project_id, merge_request_iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(pipelines) }],
      };
    }

    case "update_merge_request": {
      const args = UpdateMergeRequestSchema.parse(params.arguments);
      const { project_id, merge_request_iid, source_branch, add_blocked_by, ...options } = args;
      const addBlockedBy = add_blocked_by ?? [];
      // GitLab rejects a PUT with no fields, so a dependency-only update reads the MR instead.
      const hasFieldChanges = Object.values(options).some(value => value !== undefined);
      const mergeRequest =
        hasFieldChanges || addBlockedBy.length === 0
          ? await updateMergeRequest(project_id, options, merge_request_iid, source_branch)
          : await getMergeRequest(project_id, merge_request_iid, source_branch);
      if (addBlockedBy.length === 0) {
        return {
          content: [{ type: "text", text: JSON.stringify(mergeRequest) }],
        };
      }
      const dependencyErrors = await addMergeRequestBlockedBy(
        project_id,
        mergeRequest.iid,
        addBlockedBy
      );
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(withDependencyErrors(mergeRequest, dependencyErrors)),
          },
        ],
      };
    }

    case "merge_merge_request": {
      const args = MergeMergeRequestSchema.parse(params.arguments);
      const { project_id, merge_request_iid, ...options } = args;
      const mergeRequest = await mergeMergeRequest(project_id, options, merge_request_iid);
      return {
        content: [{ type: "text", text: JSON.stringify(mergeRequest) }],
      };
    }

    case "approve_merge_request": {
      const args = ApproveMergeRequestSchema.parse(params.arguments);
      const approvalState = await approveMergeRequest(
        args.project_id,
        args.merge_request_iid,
        args.sha,
        args.approval_password
      );
      return {
        content: [{ type: "text", text: JSON.stringify(approvalState) }],
      };
    }

    case "unapprove_merge_request": {
      const args = UnapproveMergeRequestSchema.parse(params.arguments);
      const approvalState = await unapproveMergeRequest(args.project_id, args.merge_request_iid);
      return {
        content: [{ type: "text", text: JSON.stringify(approvalState) }],
      };
    }

    case "rebase_merge_request": {
      const {
        project_id,
        merge_request_iid,
        skip_ci,
        wait,
        timeout_seconds,
        poll_interval_seconds,
      } = RebaseMergeRequestSchema.parse(params.arguments);
      if (!wait) {
        const enqueued = await rebaseMergeRequest(project_id, merge_request_iid, skip_ci);
        return { content: [{ type: "text", text: JSON.stringify(enqueued) }] };
      }
      const { mergeRequest: previous } = await getMergeRequestRebaseStatus(
        project_id,
        merge_request_iid
      );
      await rebaseMergeRequest(project_id, merge_request_iid, skip_ci);
      const mergeRequest = await waitForMergeRequestRebase(
        project_id,
        merge_request_iid,
        previous,
        timeout_seconds,
        poll_interval_seconds
      );
      const rebaseResult = {
        ...mergeRequest,
        previous_sha: previous.sha,
        head_changed: rebaseHeadMoved(previous, mergeRequest),
      };
      return { content: [{ type: "text", text: JSON.stringify(rebaseResult) }] };
    }

    case "get_merge_request_approval_state": {
      const args = GetMergeRequestApprovalStateSchema.parse(params.arguments);
      const approvalState = await getMergeRequestApprovalState(
        args.project_id,
        args.merge_request_iid
      );
      return {
        content: [{ type: "text", text: JSON.stringify(approvalState) }],
      };
    }

    case "get_merge_request_conflicts": {
      const args = GetMergeRequestConflictsSchema.parse(params.arguments);
      const conflicts = await getMergeRequestConflicts(args.project_id, args.merge_request_iid);
      return {
        content: [{ type: "text", text: JSON.stringify(conflicts) }],
      };
    }

    case "list_merge_requests": {
      const { project_id, ...options } = ListMergeRequestsSchema.parse(params.arguments);
      const cleanedOptions = cleanMutuallyExclusiveIdUsernameOptions(
        options,
        LIST_MERGE_REQUESTS_ID_USERNAME_PAIRS
      );

      const mergeRequests = await listMergeRequests(project_id, cleanedOptions);
      return {
        content: [{ type: "text", text: JSON.stringify(mergeRequests) }],
      };
    }

    case "list_group_merge_requests": {
      rejectIfStrictProjectScope("list_group_merge_requests");
      const { group_id, ...options } = ListGroupMergeRequestsSchema.parse(params.arguments);
      const cleanedOptions = cleanMutuallyExclusiveIdUsernameOptions(
        options,
        LIST_MERGE_REQUESTS_ID_USERNAME_PAIRS
      );

      const mergeRequests = await listGroupMergeRequests(group_id, cleanedOptions);
      return {
        content: [{ type: "text", text: JSON.stringify(mergeRequests) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
