/**
 * Issue link tools: the issue link CRUD tool handlers (list, get, create, delete), plus the
 * GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, and the project allowlist check) and hands it over once with
 * configureIssueLinkTools(). The fetch is read at call time, since auth/session-store.ts
 * reassigns its exported `fetch` binding when the cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  CreateIssueLinkSchema,
  DeleteIssueLinkSchema,
  GetIssueLinkSchema,
  type GitLabIssueLink,
  GitLabIssueLinkSchema,
  type GitLabIssueWithLinkDetails,
  GitLabIssueWithLinkDetailsSchema,
  ListIssueLinksSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface IssueLinkToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
}

let deps: IssueLinkToolDeps | undefined;

export function configureIssueLinkTools(next: IssueLinkToolDeps): void {
  deps = next;
}

function requireDeps(): IssueLinkToolDeps {
  if (!deps) {
    throw new Error("Issue link tools used before configureIssueLinkTools()");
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

export interface IssueLinkToolCallParams {
  name: string;
  arguments: unknown;
}

export interface IssueLinkToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * List all issue links for a specific issue
 * 이슈 관계 목록 조회
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @returns {Promise<GitLabIssueWithLinkDetails[]>} List of issues with link details
 */
async function listIssueLinks(
  projectId: string,
  issueIid: number | string
): Promise<GitLabIssueWithLinkDetails[]> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/issues/${encodeGitLabPathSegment(issueIid)}/links`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabIssueWithLinkDetailsSchema).parse(data);
}

/**
 * Get a specific issue link
 * 특정 이슈 관계 조회
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @param {number} issueLinkId - The ID of the issue link
 * @returns {Promise<GitLabIssueLink>} The issue link
 */
async function getIssueLink(
  projectId: string,
  issueIid: number | string,
  issueLinkId: number | string
): Promise<GitLabIssueLink> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/issues/${encodeGitLabPathSegment(issueIid)}/links/${encodeGitLabPathSegment(issueLinkId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabIssueLinkSchema.parse(data);
}

/**
 * Create an issue link between two issues
 * 이슈 관계 생성
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @param {string} targetProjectId - The ID or URL-encoded path of the target project
 * @param {number} targetIssueIid - The internal ID of the target project issue
 * @param {string} linkType - The type of the relation (relates_to, blocks, is_blocked_by)
 * @returns {Promise<GitLabIssueLink>} The created issue link
 */
async function createIssueLink(
  projectId: string,
  issueIid: number | string,
  targetProjectId: string,
  targetIssueIid: number | string,
  linkType: "relates_to" | "blocks" | "is_blocked_by" = "relates_to"
): Promise<GitLabIssueLink> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  targetProjectId = decodeURIComponent(targetProjectId); // Decode target project ID as well
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/issues/${encodeGitLabPathSegment(issueIid)}/links`
  );
  // The target project is subject to the same allowlist as the source project.
  const effectiveTargetProjectId = getEffectiveProjectId(targetProjectId);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({
      target_project_id: effectiveTargetProjectId,
      target_issue_iid: targetIssueIid,
      link_type: linkType,
    }),
  });

  await handleGitLabError(response);
  const data = await response.json();
  return GitLabIssueLinkSchema.parse(data);
}

/**
 * Delete an issue link
 * 이슈 관계 삭제
 *
 * @param {string} projectId - The ID or URL-encoded path of the project
 * @param {number} issueIid - The internal ID of the project issue
 * @param {number} issueLinkId - The ID of the issue link
 * @returns {Promise<void>}
 */
async function deleteIssueLink(
  projectId: string,
  issueIid: number | string,
  issueLinkId: number | string
): Promise<void> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
      getEffectiveProjectId(projectId)
    )}/issues/${encodeGitLabPathSegment(issueIid)}/links/${encodeGitLabPathSegment(issueLinkId)}`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "DELETE",
  });

  await handleGitLabError(response);
}

export async function handleIssueLinkToolCall(
  params: IssueLinkToolCallParams
): Promise<IssueLinkToolResult> {
  switch (params.name) {
    case "list_issue_links": {
      const args = ListIssueLinksSchema.parse(params.arguments);
      const links = await listIssueLinks(args.project_id, args.issue_iid);
      return {
        content: [{ type: "text", text: JSON.stringify(links) }],
      };
    }

    case "get_issue_link": {
      const args = GetIssueLinkSchema.parse(params.arguments);
      const link = await getIssueLink(args.project_id, args.issue_iid, args.issue_link_id);
      return {
        content: [{ type: "text", text: JSON.stringify(link) }],
      };
    }

    case "create_issue_link": {
      const args = CreateIssueLinkSchema.parse(params.arguments);
      const link = await createIssueLink(
        args.project_id,
        args.issue_iid,
        args.target_project_id,
        args.target_issue_iid,
        args.link_type
      );
      return {
        content: [{ type: "text", text: JSON.stringify(link) }],
      };
    }

    case "delete_issue_link": {
      const args = DeleteIssueLinkSchema.parse(params.arguments);
      await deleteIssueLink(args.project_id, args.issue_iid, args.issue_link_id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "success",
              message: "Issue link deleted successfully",
            }),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
