/**
 * Merge request diff and version tools, with the GitLab API helpers only they call.
 */

import { getMergeRequest, MERGE_REQUEST_IDENTIFIER_REQUIRED } from "./merge-requests.js";
import { URL } from "node:url";
import { z } from "zod";
import { getEffectiveApiUrl, getFetchConfig } from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import {
  GetMergeRequestDiffsSchema,
  GetMergeRequestFileDiffSchema,
  GetMergeRequestVersionSchema,
  GitLabDiffSchema,
  type GitLabMergeRequestDiff,
  type GitLabMergeRequestVersion,
  type GitLabMergeRequestVersionDetail,
  GitLabMergeRequestVersionDetailSchema,
  GitLabMergeRequestVersionSchema,
  ListMergeRequestChangedFilesSchema,
  ListMergeRequestDiffsSchema,
  ListMergeRequestVersionsSchema,
} from "../schemas.js";
import { filterDiffsByPatterns } from "../utils/helpers.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";
import { getEffectiveProjectId, handleGitLabError } from "./gitlab-request.js";

/**
 * Get merge request changes/diffs
 * MR 변경사항 조회 함수 (Function to retrieve merge request changes)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request (Either mergeRequestIid or branchName must be provided)
 * @param {string} [branchName] - The name of the branch to search for merge request by branch name (Either mergeRequestIid or branchName must be provided)
 * @param {string} [view] - The view type for the diff (inline or parallel)
 * @returns {Promise<GitLabMergeRequestDiff[]>} The merge request diffs
 */
async function getMergeRequestDiffs(
  projectId: string,
  mergeRequestIid?: number | string,
  branchName?: string,
  view?: "inline" | "parallel"
): Promise<GitLabMergeRequestDiff[]> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  if (!mergeRequestIid && !branchName) {
    throw new ToolInputError(MERGE_REQUEST_IDENTIFIER_REQUIRED);
  }

  if (branchName && !mergeRequestIid) {
    const mergeRequest = await getMergeRequest(projectId, undefined, branchName);
    mergeRequestIid = mergeRequest.iid;
  }

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/changes`
  );

  if (view) {
    url.searchParams.append("view", view);
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = (await response.json()) as { changes: unknown };
  return z.array(GitLabDiffSchema).parse(data.changes);
}

/**
 * Get merge request changes with detailed information including commits, diff_refs, and more
 * 마지막으로 추가된 상세한 MR 변경사항 조회 함수 (Detailed merge request changes retrieval function)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request (Either mergeRequestIid or branchName must be provided)
 * @param {string} [branchName] - The name of the branch to search for merge request by branch name (Either mergeRequestIid or branchName must be provided)
 * @param {boolean} [unidiff] - Return diff in unidiff format
 * @returns {Promise<any>} The complete merge request changes response
 */
async function listMergeRequestDiffs(
  projectId: string,
  mergeRequestIid?: number | string,
  branchName?: string,
  page?: number,
  perPage?: number,
  unidiff?: boolean
): Promise<any> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  if (!mergeRequestIid && !branchName) {
    throw new ToolInputError(MERGE_REQUEST_IDENTIFIER_REQUIRED);
  }

  if (branchName && !mergeRequestIid) {
    const mergeRequest = await getMergeRequest(projectId, undefined, branchName);
    mergeRequestIid = mergeRequest.iid;
  }

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/diffs`
  );

  if (page) {
    url.searchParams.append("page", page.toString());
  }

  if (perPage) {
    url.searchParams.append("per_page", perPage.toString());
  }

  if (unidiff) {
    url.searchParams.append("unidiff", "true");
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  return await response.json(); // Return full response including commits, diff_refs, changes, etc.
}

/**
 * Returns the list of changed files in a merge request WITHOUT diff content.
 * Use this as STEP 1 of code review: get file paths, then fetch diffs in batches
 * with getMergeRequestFileDiff to avoid loading the entire diff payload at once.
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number|string} [mergeRequestIid] - The internal ID of the merge request
 * @param {string} [branchName] - The name of the source branch (used to resolve MR if iid not provided)
 * @param {string[]} [excludedFilePatterns] - Regex patterns to exclude files from the result
 * @returns {Promise<any[]>} Array of changed file metadata (new_path, old_path, new_file, deleted_file, renamed_file)
 */
async function listMergeRequestChangedFiles(
  projectId: string,
  mergeRequestIid?: number | string,
  branchName?: string,
  excludedFilePatterns?: string[]
): Promise<any[]> {
  projectId = decodeURIComponent(projectId);
  if (!mergeRequestIid && !branchName) {
    throw new ToolInputError(MERGE_REQUEST_IDENTIFIER_REQUIRED);
  }

  if (branchName && !mergeRequestIid) {
    const mergeRequest = await getMergeRequest(projectId, undefined, branchName);
    mergeRequestIid = mergeRequest.iid;
  }

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/changes`
  );

  const response = await fetch(url.toString(), { ...getFetchConfig() });
  await handleGitLabError(response);
  const data = (await response.json()) as { changes: any[] };

  const rawFiles = (data.changes || []).map((f: any) => ({
    new_path: f.new_path,
    old_path: f.old_path,
    new_file: f.new_file,
    deleted_file: f.deleted_file,
    renamed_file: f.renamed_file,
  }));

  return filterDiffsByPatterns(rawFiles, excludedFilePatterns);
}

/**
 * Get diffs for specific files from a merge request.
 * Use this as STEP 2 of code review: pass file paths obtained from
 * listMergeRequestChangedFiles to fetch their diffs efficiently.
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string[]} filePaths - List of file paths to retrieve diffs for
 * @param {number|string} [mergeRequestIid] - The internal ID of the merge request
 * @param {string} [branchName] - The name of the source branch (used to resolve MR if iid not provided)
 * @param {boolean} [unidiff] - Return diff in unified diff format
 * @returns {Promise<any[]>} Array of diff objects for each requested file, or error objects for files not found
 */
async function getMergeRequestFileDiff(
  projectId: string,
  filePaths: string[],
  mergeRequestIid?: number | string,
  branchName?: string,
  unidiff?: boolean
): Promise<any[]> {
  projectId = decodeURIComponent(projectId);
  if (!mergeRequestIid && !branchName) {
    throw new ToolInputError(MERGE_REQUEST_IDENTIFIER_REQUIRED);
  }

  if (branchName && !mergeRequestIid) {
    const mergeRequest = await getMergeRequest(projectId, undefined, branchName);
    mergeRequestIid = mergeRequest.iid;
  }

  // Paginate through /diffs once, collecting all requested files.
  // More efficient than N separate searches when fetching multiple files.
  const remaining = new Set(filePaths);
  const results: any[] = [];
  const seen = new Set<string>();
  let page = 1;
  const perPage = 100;

  while (remaining.size > 0) {
    const url = new URL(
      `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
        getEffectiveProjectId(projectId)
      )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/diffs`
    );
    url.searchParams.append("page", page.toString());
    url.searchParams.append("per_page", perPage.toString());
    if (unidiff) {
      url.searchParams.append("unidiff", "true");
    }

    const response = await fetch(url.toString(), { ...getFetchConfig() });
    await handleGitLabError(response);
    const items = (await response.json()) as any[];

    if (!Array.isArray(items) || items.length === 0) {
      break;
    }

    for (const item of items) {
      if (remaining.has(item.new_path) || remaining.has(item.old_path)) {
        results.push(item);
        remaining.delete(item.new_path);
        remaining.delete(item.old_path);
      }
    }

    // A short page does not mean the end, because a server may send smaller pages than
    // asked for. The header is empty on the last page. Without it, read until a page is
    // empty or adds no new file, so a server that repeats a page cannot loop forever.
    const seenBefore = seen.size;
    for (const item of items) seen.add(JSON.stringify([item.old_path, item.new_path]));
    const nextPageHeader = response.headers.get("x-next-page");
    if (nextPageHeader === null) {
      if (seen.size === seenBefore) break;
      page++;
    } else {
      const nextPage = Number.parseInt(nextPageHeader, 10);
      if (!(nextPage > page)) break;
      page = nextPage;
    }
  }

  for (const notFound of remaining) {
    results.push({
      error: `File not found in merge request diffs: ${notFound}`,
      hint: "Use list_merge_request_changed_files to verify the correct file paths.",
    });
  }

  return results;
}

/**
 * List all versions of a merge request
 * 병합 요청의 모든 버전 목록 조회
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request
 * @returns {Promise<GitLabMergeRequestVersion[]>} List of merge request versions
 */
async function listMergeRequestVersions(
  projectId: string,
  mergeRequestIid: number | string
): Promise<GitLabMergeRequestVersion[]> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/versions`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabMergeRequestVersionSchema).parse(data);
}

/**
 * Get a specific version of a merge request
 * 병합 요청의 특정 버전 상세 정보 조회
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} mergeRequestIid - The internal ID of the merge request
 * @param {number} versionId - The ID of the version
 * @returns {Promise<GitLabMergeRequestVersionDetail>} The merge request version details
 */
async function getMergeRequestVersion(
  projectId: string,
  mergeRequestIid: number | string,
  versionId: number | string,
  unidiff?: boolean
): Promise<GitLabMergeRequestVersionDetail> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}/versions/${encodeGitLabPathSegment(versionId)}`
  );

  if (unidiff !== undefined) {
    url.searchParams.append("unidiff", String(unidiff));
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabMergeRequestVersionDetailSchema.parse(data);
}

export async function handleMergeRequestDiffToolCall(params: { name: string; arguments: unknown }) {
  switch (params.name) {
    case "get_merge_request_diffs": {
      const args = GetMergeRequestDiffsSchema.parse(params.arguments);
      const diffs = await getMergeRequestDiffs(
        args.project_id,
        args.merge_request_iid,
        args.source_branch,
        args.view
      );
      const filteredDiffs = filterDiffsByPatterns(diffs, args.excluded_file_patterns);
      return {
        content: [{ type: "text", text: JSON.stringify(filteredDiffs) }],
      };
    }

    case "list_merge_request_changed_files": {
      const args = ListMergeRequestChangedFilesSchema.parse(params.arguments);
      const files = await listMergeRequestChangedFiles(
        args.project_id,
        args.merge_request_iid,
        args.source_branch,
        args.excluded_file_patterns
      );
      return {
        content: [{ type: "text", text: JSON.stringify(files) }],
      };
    }

    case "list_merge_request_diffs": {
      const args = ListMergeRequestDiffsSchema.parse(params.arguments);
      const changes = await listMergeRequestDiffs(
        args.project_id,
        args.merge_request_iid,
        args.source_branch,
        args.page,
        args.per_page,
        args.unidiff
      );
      return {
        content: [{ type: "text", text: JSON.stringify(changes) }],
      };
    }

    case "get_merge_request_file_diff": {
      const args = GetMergeRequestFileDiffSchema.parse(params.arguments);
      const fileDiff = await getMergeRequestFileDiff(
        args.project_id,
        args.file_paths,
        args.merge_request_iid,
        args.source_branch,
        args.unidiff
      );
      return {
        content: [{ type: "text", text: JSON.stringify(fileDiff) }],
      };
    }

    case "list_merge_request_versions": {
      const args = ListMergeRequestVersionsSchema.parse(params.arguments);
      const versions = await listMergeRequestVersions(args.project_id, args.merge_request_iid);
      return {
        content: [{ type: "text", text: JSON.stringify(versions) }],
      };
    }

    case "get_merge_request_version": {
      const args = GetMergeRequestVersionSchema.parse(params.arguments);
      const version = await getMergeRequestVersion(
        args.project_id,
        args.merge_request_iid,
        args.version_id,
        args.unidiff
      );
      return {
        content: [{ type: "text", text: JSON.stringify(version) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
