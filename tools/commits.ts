/**
 * Commit tools: the commit listing, inspection, diff, file-blame, and commit-status
 * tool handlers, plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, the project allowlist check) and hands it over once with configureCommitTools().
 * The fetch is read at call time, since auth/session-store.ts reassigns its exported `fetch`
 * binding when the cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import { GITLAB_COMMIT_FILES_PER_PAGE } from "../config.js";
import {
  CreateCommitStatusSchema,
  type CreateCommitStatusOptions,
  GetCommitDiffSchema,
  GetCommitSchema,
  GetFileBlameSchema,
  type GetFileBlameOptions,
  GitLabBlameEntrySchema,
  type GitLabBlameEntry,
  type GitLabCommit,
  GitLabCommitSchema,
  type GitLabCommitStatus,
  GitLabCommitStatusSchema,
  GitLabDiffSchema,
  type GitLabMergeRequestDiff,
  type ListCommitsOptions,
  ListCommitsSchema,
  type ListCommitStatusesOptions,
  ListCommitStatusesSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { withRecoveryHint } from "../utils/error-hints.js";
import { appendFilterParams } from "../utils/tool-args.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface CommitToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
}

let deps: CommitToolDeps | undefined;

export function configureCommitTools(next: CommitToolDeps): void {
  deps = next;
}

function requireDeps(): CommitToolDeps {
  if (!deps) {
    throw new Error("Commit tools used before configureCommitTools()");
  }
  return deps;
}

const fetch: FetchFn = (input, init) => requireDeps().getFetch()(input, init);

function handleGitLabError(response: UndiciResponse): Promise<void> {
  return requireDeps().handleGitLabError(response);
}

function getEffectiveProjectId(projectId: string): string {
  return requireDeps().getEffectiveProjectId(projectId);
}

export interface CommitToolCallParams {
  name: string;
  arguments: unknown;
}

export interface CommitToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * List commits in a GitLab project repository
 * 저장소 커밋 목록 조회
 *
 * @param {string} projectId - Project ID or URL-encoded path
 * @param {ListCommitsOptions} options - List commits options
 * @returns {Promise<GitLabCommit[]>} List of commits
 */
async function listCommits(
  projectId: string,
  options: Omit<ListCommitsOptions, "project_id"> = {}
): Promise<GitLabCommit[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/commits`
  );

  // Add query parameters
  if (options.ref_name) url.searchParams.append("ref_name", options.ref_name);
  if (options.since) url.searchParams.append("since", options.since);
  if (options.until) url.searchParams.append("until", options.until);
  if (options.path) url.searchParams.append("path", options.path);
  if (options.author) url.searchParams.append("author", options.author);
  if (options.all) url.searchParams.append("all", options.all.toString());
  if (options.with_stats) url.searchParams.append("with_stats", options.with_stats.toString());
  if (options.first_parent)
    url.searchParams.append("first_parent", options.first_parent.toString());
  if (options.order) url.searchParams.append("order", options.order);
  if (options.trailers) url.searchParams.append("trailers", options.trailers.toString());
  if (options.page) url.searchParams.append("page", options.page.toString());
  if (options.per_page) url.searchParams.append("per_page", options.per_page.toString());

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);

  const data = await response.json();
  return z.array(GitLabCommitSchema).parse(data);
}

/**
 * Get a single commit
 * 단일 커밋 정보 조회
 *
 * @param {string} projectId - Project ID or URL-encoded path
 * @param {string} sha - The commit hash or name of a repository branch or tag
 * @param {boolean} [stats] - Include commit stats
 * @returns {Promise<GitLabCommit>} The commit details
 */
async function getCommit(projectId: string, sha: string, stats?: boolean): Promise<GitLabCommit> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/commits/${encodeGitLabPathSegment(sha)}`
  );

  if (stats) {
    url.searchParams.append("stats", "true");
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);

  const data = await response.json();
  return GitLabCommitSchema.parse(data);
}

/**
 * Get commit diff
 * 커밋 변경사항 조회
 *
 * @param {string} projectId - Project ID or URL-encoded path
 * @param {string} sha - The commit hash or name of a repository branch or tag
 * @param {boolean} [full_diff] - Whether to return the full diff or only first page
 * @returns {Promise<GitLabMergeRequestDiff[]>} The commit diffs
 */
async function getCommitDiff(
  projectId: string,
  sha: string,
  full_diff?: boolean
): Promise<GitLabMergeRequestDiff[]> {
  projectId = decodeURIComponent(projectId);
  const baseUrl = `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/commits/${encodeGitLabPathSegment(sha)}/diff`;

  const allDiffs: GitLabMergeRequestDiff[] = [];
  let page = 1;

  while (true) {
    const url = new URL(baseUrl);

    if (full_diff) {
      url.searchParams.append("page", page.toString());
      // Without per_page GitLab sends 20 diffs a page, so a threshold above 20 would stop
      // after a full first page. The CLI path skips startup validation, so a NaN or
      // out-of-range value is not sent and only the empty-page stop below applies.
      if (
        Number.isInteger(GITLAB_COMMIT_FILES_PER_PAGE) &&
        GITLAB_COMMIT_FILES_PER_PAGE >= 1 &&
        GITLAB_COMMIT_FILES_PER_PAGE <= 100
      ) {
        url.searchParams.append("per_page", GITLAB_COMMIT_FILES_PER_PAGE.toString());
      }
    }

    const response = await fetch(url.toString(), {
      ...getFetchConfig(),
    });

    await handleGitLabError(response);

    const data = await response.json();
    const diffs = z.array(GitLabDiffSchema).parse(data);

    allDiffs.push(...diffs);

    if (!full_diff) {
      break;
    }

    // Stop on an empty page even when GITLAB_COMMIT_FILES_PER_PAGE is NaN (e.g. CLI path).
    if (diffs.length === 0 || diffs.length < GITLAB_COMMIT_FILES_PER_PAGE) {
      break;
    }

    page++;
  }

  return allDiffs;
}

/**
 * Get blame for a file at a specific ref.
 *
 * Wraps GitLab REST endpoint
 *   GET /projects/:id/repository/files/:file_path/blame?ref=
 * Returns an array of entries; each entry has `lines` (the source lines covered)
 * and `commit` (the commit that last changed those lines: id, author, message, ...).
 *
 * @param {string} projectId  - Project ID or URL-encoded path
 * @param {Omit<GetFileBlameOptions,"project_id">} options - file_path, ref, optional range_start/range_end
 * @returns {Promise<GitLabBlameEntry[]>} Blame entries in source order.
 */
async function getFileBlame(
  projectId: string,
  options: Omit<GetFileBlameOptions, "project_id">
): Promise<GitLabBlameEntry[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/files/${encodeGitLabPathSegment(options.file_path)}/blame`
  );
  url.searchParams.append("ref", options.ref);
  if (options.range_start !== undefined && options.range_end !== undefined) {
    url.searchParams.append("range[start]", options.range_start.toString());
    url.searchParams.append("range[end]", options.range_end.toString());
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);

  const data = await response.json();
  return z.array(GitLabBlameEntrySchema).parse(data);
}

/**
 * List statuses for a commit.
 *
 * @param {string} projectId - Project ID or URL-encoded path
 * @param {string} sha - The commit hash or name of a repository branch or tag
 * @param {ListCommitStatusesOptions} options - List commit statuses options
 * @returns {Promise<GitLabCommitStatus[]>} List of commit statuses
 */
async function listCommitStatuses(
  projectId: string,
  sha: string,
  options: Omit<ListCommitStatusesOptions, "project_id" | "sha"> = {}
): Promise<GitLabCommitStatus[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/commits/${encodeGitLabPathSegment(sha)}/statuses`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabCommitStatusSchema).parse(data);
}

/**
 * Create or update a commit status.
 *
 * @param {string} projectId - Project ID or URL-encoded path
 * @param {string} sha - The commit hash
 * @param {CreateCommitStatusOptions} options - Commit status fields
 * @returns {Promise<GitLabCommitStatus>} The created commit status
 */
async function createCommitStatus(
  projectId: string,
  sha: string,
  options: Omit<CreateCommitStatusOptions, "project_id" | "sha">
): Promise<GitLabCommitStatus> {
  if (options.name && options.context) {
    throw new ToolInputError(
      withRecoveryHint(
        "Use either name or context when creating a commit status, not both.",
        "pass only name or only context; both set the same status label."
      )
    );
  }

  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/statuses/${encodeGitLabPathSegment(sha)}`
  );

  appendFilterParams(url.searchParams, options);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabCommitStatusSchema.parse(data);
}

export async function handleCommitToolCall(
  params: CommitToolCallParams
): Promise<CommitToolResult> {
  switch (params.name) {
    case "list_commits": {
      const args = ListCommitsSchema.parse(params.arguments);
      const commits = await listCommits(args.project_id, args);
      return {
        content: [{ type: "text", text: JSON.stringify(commits) }],
      };
    }

    case "get_commit": {
      const args = GetCommitSchema.parse(params.arguments);
      const commit = await getCommit(args.project_id, args.sha, args.stats);
      return {
        content: [{ type: "text", text: JSON.stringify(commit) }],
      };
    }

    case "get_commit_diff": {
      const args = GetCommitDiffSchema.parse(params.arguments);
      const diff = await getCommitDiff(args.project_id, args.sha, args.full_diff);
      return {
        content: [{ type: "text", text: JSON.stringify(diff) }],
      };
    }

    case "get_file_blame": {
      const args = GetFileBlameSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const blame = await getFileBlame(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(blame) }],
      };
    }

    case "list_commit_statuses": {
      const args = ListCommitStatusesSchema.parse(params.arguments);
      const { project_id, sha, ...options } = args;
      const statuses = await listCommitStatuses(project_id, sha, options);
      return {
        content: [{ type: "text", text: JSON.stringify(statuses) }],
      };
    }

    case "create_commit_status": {
      const args = CreateCommitStatusSchema.parse(params.arguments);
      const { project_id, sha, ...options } = args;
      const status = await createCommitStatus(project_id, sha, options);
      return {
        content: [{ type: "text", text: JSON.stringify(status) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
