/** Uploading files for markdown and downloading attachments. */

import fs from "node:fs";
import path from "node:path";
import { pipeline as streamPipeline } from "node:stream/promises";
import { URL } from "node:url";
import { File, FormData } from "undici";
import { getEffectiveApiUrl, getFetchConfig } from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import { GITLAB_DOWNLOAD_DIR, GITLAB_PERMISSION_MODE, IS_REMOTE } from "../config.js";
import {
  DownloadAttachmentSchema,
  GitLabMarkdownUpload,
  GitLabMarkdownUploadSchema,
  MarkdownUploadRemoteSchema,
  MarkdownUploadSchema,
} from "../schemas.js";
import { withRecoveryHint } from "../utils/error-hints.js";
import {
  openSafeOutputWriteStream,
  readSafeExistingFile,
  resolveDownloadRoot,
} from "../utils/helpers.js";
import { fetchWithValidatedRedirects } from "../utils/safe-redirect-fetch.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment, uploadFilenameForms } from "../utils/url.js";
import { buildDownloadUrl, buildGroupDownloadUrl } from "./download-url.js";
import {
  downloadRedirectOptions,
  getEffectiveProjectId,
  handleGitLabError,
  handleGitLabErrorWithNotFoundHint,
  rejectIfStrictProjectScope,
} from "./gitlab-request.js";

/**
 * Upload a file to a GitLab project for use in markdown content.
 *
 * Accepts either a local file path or inline base64-encoded content
 * (the latter is useful for remote deployments where the client cannot
 * write to the server's filesystem).
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {string} filePath - Path to the local file to upload (optional if content provided)
 * @param {string} content - Base64-encoded file content (optional if filePath provided)
 * @param {string} filename - Filename for the uploaded content (required when content provided)
 * @returns {Promise<GitLabMarkdownUpload>} The upload response
 */
async function markdownUpload(
  projectId: string,
  filePath?: string,
  content?: string,
  filename?: string
): Promise<GitLabMarkdownUpload> {
  projectId = decodeURIComponent(projectId);
  const effectiveProjectId = getEffectiveProjectId(projectId);

  let fileBuffer: Buffer;
  let fileName: string;

  if (IS_REMOTE && filePath) {
    throw new Error(
      "file_path cannot be used in remote mode. Provide base64-encoded content and filename instead."
    );
  }

  if (content) {
    // Inline content mode (remote deployments)
    fileBuffer = Buffer.from(content, "base64");
    fileName = filename || "upload";
  } else if (filePath) {
    // Local file mode — reject absolute/traversal/symlink escapes before reading.
    // The path rules are input errors the model can fix, so return them as tool
    // results with a hint, like the other input errors.
    let safeFile: { buffer: Buffer; basename: string };
    try {
      safeFile = readSafeExistingFile(filePath, "file_path");
    } catch (error) {
      if (error instanceof Error && /^(Invalid file_path:|File not found:)/.test(error.message)) {
        throw new ToolInputError(
          withRecoveryHint(
            error.message,
            "pass a path relative to the MCP server's working directory (absolute paths and '..' are rejected); copy the file there first if it is elsewhere."
          )
        );
      }
      throw error;
    }
    fileBuffer = safeFile.buffer;
    fileName = safeFile.basename;
  } else {
    throw new ToolInputError(
      withRecoveryHint(
        "Either file_path or content must be provided",
        "pass a non-empty file_path, or base64 content with filename."
      )
    );
  }

  // Create form data
  const form = new FormData();
  form.append("file", new File([fileBuffer], fileName, { type: "application/octet-stream" }));

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/uploads`
  );

  const defaultFetchConfig = getFetchConfig();
  delete defaultFetchConfig.headers["Content-Type"];

  const response = await fetch(url.toString(), {
    ...defaultFetchConfig,
    method: "POST",
    body: form,
  });

  if (!response.ok) {
    await handleGitLabError(response);
  }

  const data = await response.json();
  return GitLabMarkdownUploadSchema.parse(data);
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
};

function getImageMimeType(filename: string): string | null {
  const ext = path.extname(filename).toLowerCase();
  return IMAGE_MIME_TYPES[ext] ?? null;
}

function getSafeAttachmentFilename(filename: string): string {
  if (
    !filename ||
    filename === "." ||
    filename === ".." ||
    filename.includes("/") ||
    filename.includes("\\")
  ) {
    throw new ToolInputError(
      withRecoveryHint(
        "Invalid filename: directory separators are not allowed.",
        "pass only the last segment of the upload URL (/uploads/<secret>/<filename>), without / or \\."
      )
    );
  }

  return filename;
}

interface DownloadAttachmentResult {
  buffer: Buffer;
  filename: string;
  mimeType: string | null;
  savedPath?: string;
  byteLength?: number;
}

/** Where an upload lives: GitLab serves each one only from the scope it was uploaded to. */
type UploadScope = { projectId: string } | { groupId: string };

// GitLab answers 404 when the scope is wrong, so the hint names the other one.
const PROJECT_UPLOAD_NOT_FOUND_HINT =
  "check project_id, secret, and filename. If the upload is in an epic or another group-level work item, pass group_id (the work item's namespace) instead of project_id.";

const GROUP_UPLOAD_NOT_FOUND_HINT =
  "check group_id, secret, and filename. If the upload is in a project's issue, merge request, or wiki, pass project_id instead of group_id.";

async function downloadAttachment(
  scope: UploadScope,
  secret: string,
  filename: string,
  localPath?: string,
  metadataOnly = false
): Promise<DownloadAttachmentResult> {
  // The segment encoder decodes first, so group%2Fsubgroup and group/subgroup both
  // reach GitLab as one group%2Fsubgroup segment.
  const scopePath =
    "groupId" in scope
      ? `groups/${encodeGitLabPathSegment(scope.groupId)}`
      : `projects/${encodeGitLabPathSegment(getEffectiveProjectId(scope.projectId))}`;
  const requestedFilename = getSafeAttachmentFilename(filename);

  const fetchUpload = (name: string) =>
    fetchWithValidatedRedirects(
      new URL(
        `${getEffectiveApiUrl()}/${scopePath}/uploads/${encodeGitLabPathSegment(secret)}/${encodeGitLabPathSegment(name)}`
      ).toString(),
      downloadRedirectOptions()
    );

  // GitLab answers 404 when the name's accents are in another Unicode form than the
  // stored one. The result and a saved file take the name decoded, as GitLab stores it,
  // so no form may hold a separator.
  const [firstName = requestedFilename, ...alternatives] = uploadFilenameForms(
    requestedFilename
  ).filter(name => !name.includes("/") && !name.includes("\\"));
  let safeFilename = firstName;
  let response = await fetchUpload(safeFilename);
  for (const candidate of alternatives) {
    if (response.status !== 404) {
      break;
    }
    await response.body?.cancel();
    safeFilename = candidate;
    response = await fetchUpload(candidate);
  }

  if (!response.ok) {
    await handleGitLabErrorWithNotFoundHint(
      response,
      "groupId" in scope ? GROUP_UPLOAD_NOT_FOUND_HINT : PROJECT_UPLOAD_NOT_FOUND_HINT
    );
  }

  const mimeType = getImageMimeType(safeFilename);

  if (metadataOnly) {
    const headerLength = Number(response.headers.get("content-length"));
    if (response.body) {
      await response.body.cancel();
    }
    return {
      buffer: Buffer.alloc(0),
      filename: safeFilename,
      mimeType,
      byteLength: Number.isFinite(headerLength) ? headerLength : undefined,
    };
  }

  // Non-image files, and images with local_path, are saved as new files under the
  // download directory. Upload names and local_path come from untrusted content, so
  // dot names (.git, .vscode, .envrc) are refused and existing files are never replaced.
  if (!mimeType || localPath) {
    if (!response.body) {
      throw new Error("No response body from GitLab");
    }
    const { stream: saveStream, path: savePath } = openSafeOutputWriteStream(
      safeFilename,
      localPath,
      "local_path",
      resolveDownloadRoot(GITLAB_DOWNLOAD_DIR),
      { exclusive: true, rejectDotNames: true }
    );

    // Stream directly to disk instead of buffering in memory
    try {
      await streamPipeline(response.body, saveStream);
    } catch (error) {
      // The file was created by this call; drop the partial copy so a retry can succeed.
      fs.rmSync(savePath, { force: true });
      throw error;
    }
    return { buffer: Buffer.alloc(0), filename: safeFilename, mimeType, savedPath: savePath };
  }

  // Images returned inline — buffer into memory for base64 encoding
  const buffer = Buffer.from(await response.arrayBuffer());
  return { buffer, filename: safeFilename, mimeType };
}

export async function handleAttachmentToolCall(params: { name: string; arguments: unknown }) {
  switch (params.name) {
    case "upload_markdown": {
      if (IS_REMOTE) {
        const args = MarkdownUploadRemoteSchema.parse(params.arguments);
        const upload = await markdownUpload(
          args.project_id,
          undefined,
          args.content,
          args.filename
        );
        return {
          content: [{ type: "text", text: JSON.stringify(upload) }],
        };
      }
      const args = MarkdownUploadSchema.parse(params.arguments);
      const upload = await markdownUpload(args.project_id, args.file_path);
      return {
        content: [{ type: "text", text: JSON.stringify(upload) }],
      };
    }

    case "download_attachment": {
      const args = DownloadAttachmentSchema.parse(params.arguments);
      // The schema allows exactly one of the two.
      const scope: UploadScope =
        args.group_id !== undefined
          ? { groupId: args.group_id }
          : { projectId: args.project_id ?? "" };
      if ("groupId" in scope) {
        // A group upload belongs to no project, so a strict project scope refuses it,
        // as it does the other group tools.
        rejectIfStrictProjectScope("download_attachment with group_id");
      }

      if (IS_REMOTE && args.local_path) {
        throw new Error(
          "local_path cannot be used in remote mode — use the returned download_url instead"
        );
      }

      // In remote mode for non-image files, return proxy URL
      const mimeType = getImageMimeType(args.filename);
      if (IS_REMOTE && !mimeType) {
        const resourceParams = { secret: args.secret, filename: args.filename };
        const downloadUrl =
          "groupId" in scope
            ? buildGroupDownloadUrl("group-attachment", scope.groupId, resourceParams)
            : buildDownloadUrl("attachment", scope.projectId, resourceParams);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ download_url: downloadUrl, filename: args.filename }),
            },
          ],
        };
      }

      // Readonly mode never writes to disk: images still come back inline.
      if (
        GITLAB_PERMISSION_MODE === "readonly" &&
        !args.metadata_only &&
        (!mimeType || args.local_path)
      ) {
        throw new Error(
          "download_attachment saves this file to disk, which readonly mode does not allow. Only images without local_path can be downloaded in readonly mode."
        );
      }

      const result = await downloadAttachment(
        scope,
        args.secret,
        args.filename,
        args.local_path,
        args.metadata_only === true
      );

      if (args.metadata_only) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                filename: result.filename,
                mimeType: result.mimeType,
                byte_length: result.byteLength ?? result.buffer.byteLength,
                metadata_only: true,
              }),
            },
          ],
        };
      }

      if (result.mimeType && !args.local_path) {
        // Return image inline as base64 so the AI can see it
        const base64 = result.buffer.toString("base64");
        return {
          content: [
            { type: "image", data: base64, mimeType: result.mimeType },
            {
              type: "text",
              text: JSON.stringify({ filename: result.filename, mimeType: result.mimeType }),
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ success: true, file_path: result.savedPath }),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
