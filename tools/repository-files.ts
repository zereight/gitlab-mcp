/**
 * Repository file & tree tools: file content reads, single-file writes,
 * targeted file patching, atomic multi-file commits, and repository tree
 * listings (get_file_contents, create_or_update_file, update_file_patch,
 * push_files, get_repository_tree), plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch,
 * GitLab error handling, effective project ID resolution, default branch lookup,
 * GitLabApiError factory, default file encoding, permission mode, and handler
 * masking mark) and hands it over once with configureRepositoryFileTools(). The
 * fetch is read at call time, since auth/session-store.ts reassigns its exported
 * `fetch` binding when the cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import type { GitLabPermissionMode } from "../config.js";
import {
  CreateOrUpdateFileSchema,
  type FileOperation,
  GetFileContentsSchema,
  type GetRepositoryTreeOptions,
  GetRepositoryTreeSchema,
  type GitLabCommit,
  GitLabCommitSchema,
  type GitLabContent,
  GitLabContentSchema,
  type GitLabCreateUpdateFileResponse,
  GitLabCreateUpdateFileResponseSchema,
  type GitLabTreeItem,
  GitLabTreeItemSchema,
  PushFilesSchema,
  UpdateFilePatchSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { withRecoveryHint } from "../utils/error-hints.js";
import { sliceFileLines } from "../utils/file-line-range.js";
import {
  encodeRepoFilePayloadContent,
  fileOperationsIncludeDeleteOrMove,
  toGitLabCommitActions,
  type RepoFileEncoding,
} from "../utils/gitlab-commit-actions.js";
import {
  applySearchReplace,
  applyUnifiedDiff,
  parseSearchReplaceBlocks,
} from "../utils/patch-helper.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface RepositoryFileToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  getDefaultBranchRef: (projectId: string) => Promise<string>;
  createGitLabApiError: (message: string, response: UndiciResponse) => Error;
  getRepoFileEncoding: () => RepoFileEncoding;
  getPermissionMode: () => GitLabPermissionMode;
  maskedByHandler: <T extends object>(result: T) => T;
}

let deps: RepositoryFileToolDeps | undefined;

export function configureRepositoryFileTools(next: RepositoryFileToolDeps): void {
  deps = next;
}

function requireDeps(): RepositoryFileToolDeps {
  if (!deps) {
    throw new Error("Repository file tools used before configureRepositoryFileTools()");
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

function getDefaultBranchRef(projectId: string): Promise<string> {
  return requireDeps().getDefaultBranchRef(projectId);
}

function createGitLabApiError(message: string, response: UndiciResponse): Error {
  return requireDeps().createGitLabApiError(message, response);
}

function getRepoFileEncoding(): RepoFileEncoding {
  return requireDeps().getRepoFileEncoding();
}

function getPermissionMode(): GitLabPermissionMode {
  return requireDeps().getPermissionMode();
}

function maskedByHandler<T extends object>(result: T): T {
  return requireDeps().maskedByHandler(result);
}

export interface RepositoryFileToolCallParams {
  name: string;
  arguments: unknown;
}

export interface RepositoryFileToolCallContext {
  readonly maskValue: (<T>(value: T) => T) | undefined;
}

export interface RepositoryFileToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * Get the contents of a file from a GitLab project
 * 파일 내용 조회 (Get file contents)
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string} filePath - The path of the file to get
 * @param {string} [ref] - The name of the branch, tag or commit
 * @returns {Promise<GitLabContent>} The file content
 */
async function getFileContents(
  projectId: string | undefined,
  filePath: string,
  ref?: string
): Promise<GitLabContent> {
  const decodedProjectId = projectId ? decodeURIComponent(projectId) : "";
  const effectiveProjectId = getEffectiveProjectId(decodedProjectId);
  const encodedPath = encodeGitLabPathSegment(filePath);

  // Fall back to default branch if ref is not provided
  if (!ref) {
    ref = await getDefaultBranchRef(decodedProjectId);
  }

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/repository/files/${encodedPath}`
  );

  url.searchParams.append("ref", ref);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  // Handle file not found (the Files API also answers 404 for a directory or an unknown ref)
  if (response.status === 404) {
    throw createGitLabApiError(
      withRecoveryHint(
        `File not found: ${filePath}`,
        "check file_path and ref; to list a directory, use get_repository_tree."
      ),
      response
    );
  }

  await handleGitLabError(response);
  const data = await response.json();
  const parsedData = GitLabContentSchema.parse(data);

  // Decode Base64-encoded text files while preserving binary content losslessly.
  if (!Array.isArray(parsedData) && typeof parsedData.content === "string") {
    const decodedContent = Buffer.from(parsedData.content, "base64");
    const utf8Content = decodedContent.toString("utf8");

    if (Buffer.from(utf8Content, "utf8").equals(decodedContent)) {
      parsedData.content = utf8Content;
      parsedData.encoding = "utf8";
    }
  }

  return parsedData;
}

/**
 * Read a blob's stored bytes. The Files API converts text that is not stored as
 * UTF-8 (UTF-16, ISO-8859-1) to UTF-8 before encoding it, so only the raw blob
 * shows how a file is really stored.
 */
async function getRepositoryBlobRaw(projectId: string, blobSha: string): Promise<Buffer> {
  const effectiveProjectId = getEffectiveProjectId(decodeURIComponent(projectId));
  const url = `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/repository/blobs/${encodeGitLabPathSegment(blobSha)}/raw`;
  const response = await fetch(url, { ...getFetchConfig() });
  await handleGitLabError(response);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Create or update a file in a GitLab project
 * 파일 생성 또는 업데이트
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string} filePath - The path of the file to create or update
 * @param {string} content - The content of the file
 * @param {string} commitMessage - The commit message
 * @param {string} branch - The branch name
 * @param {string} [previousPath] - The previous path of the file in case of rename
 * @returns {Promise<GitLabCreateUpdateFileResponse>} The file update response
 */
async function createOrUpdateFile(
  projectId: string,
  filePath: string,
  content: string,
  commitMessage: string,
  branch: string,
  previousPath?: string,
  last_commit_id?: string,
  commit_id?: string,
  encoding?: RepoFileEncoding
): Promise<GitLabCreateUpdateFileResponse> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const encodedPath = encodeGitLabPathSegment(filePath);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/files/${encodedPath}`
  );

  const defaultEncoding = getRepoFileEncoding();
  const resolvedEncoding = encoding ?? defaultEncoding;
  const body: Record<string, unknown> = {
    branch,
    content:
      encoding !== undefined ? content : encodeRepoFilePayloadContent(content, defaultEncoding),
    commit_message: commitMessage,
    encoding: resolvedEncoding,
    ...(previousPath ? { previous_path: previousPath } : {}),
  };

  // Check if file exists
  let method = "POST";
  try {
    // Get file contents to check existence and retrieve commit IDs
    const fileData = await getFileContents(projectId, filePath, branch);
    method = "PUT";

    // If fileData is not an array, it's a file content object with commit IDs
    if (!Array.isArray(fileData)) {
      // Use commit IDs from the file data if not provided in parameters
      if (!commit_id && fileData.commit_id) {
        body.commit_id = fileData.commit_id;
      } else if (commit_id) {
        body.commit_id = commit_id;
      }

      if (!last_commit_id && fileData.last_commit_id) {
        body.last_commit_id = fileData.last_commit_id;
      } else if (last_commit_id) {
        body.last_commit_id = last_commit_id;
      }
    }
  } catch (error) {
    if (!(error instanceof Error && error.message.includes("File not found"))) {
      throw error;
    }
    // File doesn't exist, use POST - no need for commit IDs for new files
    // But still use any provided as parameters if they exist
    if (commit_id) {
      body.commit_id = commit_id;
    }
    if (last_commit_id) {
      body.last_commit_id = last_commit_id;
    }
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      response
    );
  }

  const data = await response.json();
  return GitLabCreateUpdateFileResponseSchema.parse(data);
}

/**
 * Update an existing file with a single PUT. Unlike createOrUpdateFile it never
 * creates the file, and it sends lastCommitId as given, so GitLab rejects the
 * commit if the file was changed or deleted since the caller read it.
 */
async function updateExistingFile(
  projectId: string,
  filePath: string,
  content: string,
  commitMessage: string,
  branch: string,
  lastCommitId?: string
): Promise<GitLabCreateUpdateFileResponse> {
  projectId = decodeURIComponent(projectId);
  const defaultEncoding = getRepoFileEncoding();
  const url = `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/files/${encodeGitLabPathSegment(filePath)}`;
  const body: Record<string, unknown> = {
    branch,
    content: encodeRepoFilePayloadContent(content, defaultEncoding),
    commit_message: commitMessage,
    encoding: defaultEncoding,
    ...(lastCommitId ? { last_commit_id: lastCommitId } : {}),
  };

  const response = await fetch(url, {
    ...getFetchConfig(),
    method: "PUT",
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      response
    );
  }

  return GitLabCreateUpdateFileResponseSchema.parse(await response.json());
}

/**
 * Create a commit in a GitLab project repository
 * 저장소에 커밋 생성
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string} message - The commit message
 * @param {string} branch - The branch name
 * @param {FileOperation[]} actions - Array of file operations for the commit
 * @returns {Promise<GitLabCommit>} The created commit
 */
async function createCommit(
  projectId: string,
  message: string,
  branch: string,
  actions: FileOperation[]
): Promise<GitLabCommit> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/commits`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({
      branch,
      commit_message: message,
      actions: toGitLabCommitActions(actions, getRepoFileEncoding()),
    }),
  });

  if (response.status === 400) {
    const errorBody = await response.text();
    throw createGitLabApiError(`Invalid request: ${errorBody}`, response);
  }

  if (!response.ok) {
    const errorBody = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      response
    );
  }

  const data = await response.json();
  return GitLabCommitSchema.parse(data);
}

/**
 * Get the repository tree for a project
 * @param {GetRepositoryTreeOptions} options - Options for the tree
 * @returns Parsed tree items plus optional keyset and offset pagination metadata.
 */
async function getRepositoryTree(
  options: GetRepositoryTreeOptions
): Promise<{ items: GitLabTreeItem[]; next_page_token?: string; next_page?: string }> {
  options.project_id = decodeURIComponent(options.project_id); // Decode project_id within options
  const queryParams = new URLSearchParams();
  if (options.path) queryParams.append("path", options.path);
  if (options.ref) queryParams.append("ref", options.ref);
  if (options.recursive) queryParams.append("recursive", "true");
  if (options.per_page) queryParams.append("per_page", options.per_page.toString());
  if (options.page) queryParams.append("page", options.page.toString());
  if (options.page_token) queryParams.append("page_token", options.page_token);
  if (options.pagination) queryParams.append("pagination", options.pagination);

  const response = await fetch(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(options.project_id)
    )}/repository/tree?${queryParams.toString()}`,
    { ...getFetchConfig() }
  );

  if (response.status === 404) {
    throw createGitLabApiError("Repository or path not found", response);
  }

  if (!response.ok) {
    throw createGitLabApiError(`Failed to get repository tree: ${response.statusText}`, response);
  }

  const data = await response.json();
  const items = z.array(GitLabTreeItemSchema).parse(data);
  const next_page_token = response.headers.get("x-next-page-token") || undefined;
  // x-next-page is a page number, not a keyset token: never send it as page_token.
  const next_page = response.headers.get("x-next-page") || undefined;
  return { items, next_page_token, next_page };
}

export async function handleRepositoryFileToolCall(
  params: RepositoryFileToolCallParams,
  context: RepositoryFileToolCallContext = { maskValue: undefined }
): Promise<RepositoryFileToolResult> {
  switch (params.name) {
    case "get_file_contents": {
      const args = GetFileContentsSchema.parse(params.arguments);
      const contents = await getFileContents(args.project_id, args.file_path, args.ref);
      const lineRangeRequested = args.offset !== undefined || args.limit !== undefined;
      // A line range applies only to decoded text; base64 content is returned whole.
      if (!lineRangeRequested || Array.isArray(contents) || contents.encoding !== "utf8") {
        return {
          content: [{ type: "text", text: JSON.stringify(contents) }],
        };
      }
      // Mask the whole file once, then cut the range, so a cut cannot split a secret
      // and offset, returned_lines and total_lines count lines of the returned text.
      const masked = context.maskValue ? context.maskValue(contents) : contents;
      return maskedByHandler({
        content: [
          {
            type: "text",
            text: JSON.stringify({ ...masked, ...sliceFileLines(masked.content, args) }),
          },
        ],
      });
    }

    case "create_or_update_file": {
      const args = CreateOrUpdateFileSchema.parse(params.arguments);
      const result = await createOrUpdateFile(
        args.project_id,
        args.file_path,
        args.content,
        args.commit_message,
        args.branch,
        args.previous_path,
        args.last_commit_id,
        args.commit_id,
        args.encoding
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "update_file_patch": {
      const args = UpdateFilePatchSchema.parse(params.arguments);
      const { project_id, file_path, branch, patch_type, patch, dry_run, allow_multiple } = args;

      // Read the file from the branch the commit goes to
      const file = await getFileContents(project_id, file_path, branch);
      if (Array.isArray(file)) {
        throw new ToolInputError(
          withRecoveryHint(
            `${file_path} is a directory, not a file`,
            "pass the path of a single file; use get_repository_tree to list a directory."
          )
        );
      }
      const notUtf8 = () =>
        new ToolInputError(
          withRecoveryHint(
            `${file_path} is not stored as UTF-8 text and cannot be patched`,
            "use create_or_update_file to write the whole file in the encoding it needs."
          )
        );
      if (file.encoding !== "utf8" || !file.blob_id) {
        throw notUtf8();
      }
      // The Files API converts non-UTF-8 text to UTF-8, so check the stored bytes of the
      // same blob: patching converted text would re-encode the lines the patch leaves alone.
      const rawBytes = await getRepositoryBlobRaw(project_id, file.blob_id);
      let rawText: string;
      try {
        rawText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawBytes);
      } catch {
        throw notUtf8();
      }
      if (rawText !== file.content) {
        throw notUtf8();
      }

      let result: { description: string; changes: number; summary: string; preview: string };
      if (patch_type === "search_replace") {
        const blocks = parseSearchReplaceBlocks(patch);
        if (blocks.length === 0) {
          throw new ToolInputError(
            withRecoveryHint(
              "No valid search/replace blocks found. Expected format: <<<<<<< SEARCH\\ntext\\n=======\\nnew text\\n>>>>>>> REPLACE",
              'put each <<<<<<< SEARCH, =======, and >>>>>>> REPLACE marker on its own line, or set patch_type to "unified_diff".'
            )
          );
        }
        result = applySearchReplace(file.content, blocks, allow_multiple, "file");
      } else {
        result = applyUnifiedDiff(file.content, patch, "file");
      }

      if (dry_run) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                status: "preview",
                dry_run: true,
                changes: result.changes,
                summary: result.summary,
                preview: result.preview,
              }),
            },
          ],
        };
      }

      // Commit against the version just read: GitLab rejects the update if the file
      // changed or was deleted since, instead of overwriting or recreating it.
      // `||`, not `??`: an empty caller ID falls back to the one read with the file.
      const commit = await updateExistingFile(
        project_id,
        file_path,
        result.description,
        args.commit_message,
        branch,
        args.last_commit_id || file.last_commit_id
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "success",
              changes: result.changes,
              summary: result.summary,
              preview: result.preview,
              file_path: commit.file_path,
              branch: commit.branch,
              ...(commit.commit_id ? { commit_id: commit.commit_id } : {}),
            }),
          },
        ],
      };
    }

    case "push_files": {
      const args = PushFilesSchema.parse(params.arguments);
      if (getPermissionMode() === "modify" && fileOperationsIncludeDeleteOrMove(args.files)) {
        throw new Error("push_files does not allow delete or move actions in modify mode");
      }
      const result = await createCommit(
        args.project_id,
        args.commit_message,
        args.branch,
        args.files.map(f => ({
          path: f.file_path,
          content: f.content,
          action: f.action,
          encoding: f.encoding,
          previous_path: f.previous_path,
        }))
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "get_repository_tree": {
      const args = GetRepositoryTreeSchema.parse(params.arguments);
      const { items, next_page_token, next_page } = await getRepositoryTree(args);
      let pagination_note: string;
      if (next_page_token) {
        pagination_note =
          "Pass next_page_token as page_token with pagination=keyset to retrieve the next page.";
      } else if (next_page) {
        pagination_note =
          args.pagination === "keyset"
            ? "GitLab returned offset pagination for this request; pass next_page as page to retrieve the next page."
            : "Pass next_page as page to retrieve the next page.";
      } else if (args.pagination === "keyset") {
        pagination_note = "No next_page_token was returned; this is the final keyset page.";
      } else {
        pagination_note = "No next_page was returned; this is the final page.";
      }
      // Calls that do not opt in to pagination keep the legacy array response.
      const result =
        args.pagination === "keyset" || args.page !== undefined || next_page_token
          ? {
              items,
              ...(next_page_token ? { next_page_token } : {}),
              ...(next_page ? { next_page } : {}),
              pagination_note,
            }
          : items;
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
