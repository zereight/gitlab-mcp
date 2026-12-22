/**
 * Branch tools: the branch, branch diff, protected branch, and default branch tool handlers
 * (create_branch, get_branch_diffs, get_branch, list_branches, delete_branch,
 * list_protected_branches, get_protected_branch, protect_branch, update_protected_branch,
 * unprotect_branch, update_default_branch), plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, effective project ID resolution, default branch lookup, and the GitLabApiError
 * factory for its instanceof checks) and hands it over once with configureBranchTools(). The
 * fetch is read at call time, since auth/session-store.ts reassigns its exported `fetch`
 * binding when the cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  CreateBranchOptionsSchema,
  CreateBranchSchema,
  DeleteBranchSchema,
  GetBranchDiffsSchema,
  GetBranchSchema,
  GetProtectedBranchSchema,
  GitLabBranchSchema,
  type GitLabCompareResult,
  GitLabCompareResultSchema,
  GitLabProtectedBranchSchema,
  type GitLabReference,
  GitLabReferenceSchema,
  ListBranchesSchema,
  ListProtectedBranchesSchema,
  ProtectBranchSchema,
  UnprotectBranchSchema,
  UpdateDefaultBranchSchema,
  UpdateProtectedBranchSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { filterDiffsByPatterns } from "../utils/helpers.js";
import { redactSensitiveGitLabFields } from "../utils/redact-sensitive.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface BranchToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  getDefaultBranchRef: (projectId: string) => Promise<string>;
  /** index.ts's GitLabApiError factory, preserving instanceof checks and HTTP metadata. */
  createGitLabApiError: (message: string, response?: UndiciResponse) => Error;
}

let deps: BranchToolDeps | undefined;

export function configureBranchTools(next: BranchToolDeps): void {
  deps = next;
}

function requireDeps(): BranchToolDeps {
  if (!deps) {
    throw new Error("Branch tools used before configureBranchTools()");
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

function createGitLabApiError(message: string, response?: UndiciResponse): Error {
  return requireDeps().createGitLabApiError(message, response);
}

export interface BranchToolCallParams {
  name: string;
  arguments: unknown;
}

export interface BranchToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * Create a new branch in a GitLab project.
 */
async function createBranch(
  projectId: string,
  options: z.infer<typeof CreateBranchOptionsSchema>
): Promise<GitLabReference> {
  projectId = decodeURIComponent(projectId); // Decode project ID
  const effectiveProjectId = getEffectiveProjectId(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/repository/branches`
  );

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify({
      branch: options.name,
      ref: options.ref,
    }),
  });

  await handleGitLabError(response);
  return GitLabReferenceSchema.parse(await response.json());
}

/**
 * Get branch comparison diffs.
 */
async function getBranchDiffs(
  projectId: string,
  from: string,
  to: string,
  straight?: boolean
): Promise<GitLabCompareResult> {
  projectId = decodeURIComponent(projectId); // Decode project ID

  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/compare`
  );

  url.searchParams.append("from", from);
  url.searchParams.append("to", to);

  if (straight !== undefined) {
    url.searchParams.append("straight", straight.toString());
  }

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw createGitLabApiError(
      `GitLab API error: ${response.status} ${response.statusText}\n${errorBody}`,
      response
    );
  }

  const data = await response.json();
  return GitLabCompareResultSchema.parse(data);
}

export async function handleBranchToolCall(
  params: BranchToolCallParams
): Promise<BranchToolResult> {
  switch (params.name) {
    case "create_branch": {
      const args = CreateBranchSchema.parse(params.arguments);
      let ref = args.ref;
      if (!ref) {
        ref = await getDefaultBranchRef(args.project_id);
      }

      const branch = await createBranch(args.project_id, {
        name: args.branch,
        ref,
      });

      return {
        content: [{ type: "text", text: JSON.stringify(branch) }],
      };
    }

    case "get_branch_diffs": {
      const args = GetBranchDiffsSchema.parse(params.arguments);
      const diffResp = await getBranchDiffs(args.project_id, args.from, args.to, args.straight);
      diffResp.diffs = filterDiffsByPatterns(diffResp.diffs, args.excluded_file_patterns);
      return {
        content: [{ type: "text", text: JSON.stringify(diffResp) }],
      };
    }

    case "get_branch": {
      const args = GetBranchSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/branches/${encodeGitLabPathSegment(args.branch_name)}`
      );

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = await response.json();
      const branch = GitLabBranchSchema.parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(branch) }],
      };
    }

    case "list_branches": {
      const args = ListBranchesSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/branches`
      );

      if (args.search) {
        url.searchParams.append("search", args.search);
      }
      if (args.page) {
        url.searchParams.append("page", args.page.toString());
      }
      if (args.per_page) {
        url.searchParams.append("per_page", args.per_page.toString());
      }

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = await response.json();
      const branches = z.array(GitLabBranchSchema).parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(branches) }],
      };
    }

    case "delete_branch": {
      const args = DeleteBranchSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/repository/branches/${encodeGitLabPathSegment(args.branch_name)}`
      );

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
        method: "DELETE",
      });

      await handleGitLabError(response);

      return {
        content: [
          { type: "text", text: JSON.stringify({ status: "deleted", branch: args.branch_name }) },
        ],
      };
    }

    case "list_protected_branches": {
      const args = ListProtectedBranchesSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const effectiveProjectId = getEffectiveProjectId(projectId);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/protected_branches`
      );
      if (args.search) url.searchParams.append("search", args.search);
      if (args.page) url.searchParams.append("page", String(args.page));
      if (args.per_page) url.searchParams.append("per_page", String(args.per_page));

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = z.array(GitLabProtectedBranchSchema).parse(await response.json());
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
      };
    }

    case "get_protected_branch": {
      const args = GetProtectedBranchSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const effectiveProjectId = getEffectiveProjectId(projectId);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/protected_branches/${encodeGitLabPathSegment(args.branch_name)}`
      );

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = GitLabProtectedBranchSchema.parse(await response.json());
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
      };
    }

    case "protect_branch": {
      const args = ProtectBranchSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const effectiveProjectId = getEffectiveProjectId(projectId);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/protected_branches`
      );

      const body: Record<string, unknown> = { name: args.branch_name };
      if (args.push_access_level !== undefined) body.push_access_level = args.push_access_level;
      if (args.merge_access_level !== undefined) body.merge_access_level = args.merge_access_level;
      if (args.unprotect_access_level !== undefined)
        body.unprotect_access_level = args.unprotect_access_level;
      if (args.allow_force_push !== undefined) body.allow_force_push = args.allow_force_push;
      if (args.code_owner_approval_required !== undefined)
        body.code_owner_approval_required = args.code_owner_approval_required;

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
        method: "POST",
        body: JSON.stringify(body),
      });

      await handleGitLabError(response);
      const data = GitLabProtectedBranchSchema.parse(await response.json());
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
      };
    }

    case "update_protected_branch": {
      const args = UpdateProtectedBranchSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const effectiveProjectId = getEffectiveProjectId(projectId);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/protected_branches/${encodeGitLabPathSegment(args.branch_name)}`
      );

      const body: Record<string, unknown> = {};
      if (args.allow_force_push !== undefined) body.allow_force_push = args.allow_force_push;
      if (args.code_owner_approval_required !== undefined)
        body.code_owner_approval_required = args.code_owner_approval_required;
      if (args.allowed_to_push?.length) body.allowed_to_push = args.allowed_to_push;
      if (args.allowed_to_merge?.length) body.allowed_to_merge = args.allowed_to_merge;
      if (args.allowed_to_unprotect?.length) body.allowed_to_unprotect = args.allowed_to_unprotect;

      // GitLab docs: keep at least one unprotect grant, or the rule can no longer be
      // changed or removed. Only requests that destroy an unprotect record pay for this GET.
      // Best-effort preflight: PATCH has no conditional update, so a change made to the
      // rule between this GET and the PATCH is not detected.
      if (args.allowed_to_unprotect?.some(entry => entry._destroy === true)) {
        const destroyedIds = new Set(
          args.allowed_to_unprotect.filter(entry => entry._destroy === true).map(entry => entry.id)
        );
        const currentResponse = await fetch(url.toString(), {
          ...getFetchConfig(),
        });
        await handleGitLabError(currentResponse);
        const current = GitLabProtectedBranchSchema.parse(await currentResponse.json());
        // Records without an id cannot be destroyed by id, so they stay.
        const kept = (current.unprotect_access_levels ?? []).filter(
          record => record.id === undefined || !destroyedIds.has(record.id)
        ).length;
        // Entries with an id change an existing record; only entries without one add a grant.
        const added = args.allowed_to_unprotect.filter(
          entry => entry._destroy !== true && entry.id === undefined
        ).length;
        if (kept + added === 0) {
          throw new ToolInputError(
            `Refusing to update protected branch '${args.branch_name}': this request would remove every allowed_to_unprotect record, and GitLab advises keeping at least one so the rule can still be changed or removed. Keep one existing record or add a replacement entry in the same request.`
          );
        }
      }

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
        method: "PATCH",
        body: JSON.stringify(body),
      });

      await handleGitLabError(response);
      const data = GitLabProtectedBranchSchema.parse(await response.json());
      return {
        content: [{ type: "text", text: JSON.stringify(data) }],
      };
    }

    case "unprotect_branch": {
      const args = UnprotectBranchSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const effectiveProjectId = getEffectiveProjectId(projectId);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/protected_branches/${encodeGitLabPathSegment(args.branch_name)}`
      );

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
        method: "DELETE",
      });

      await handleGitLabError(response);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ status: "unprotected", branch: args.branch_name }),
          },
        ],
      };
    }

    case "update_default_branch": {
      const args = UpdateDefaultBranchSchema.parse(params.arguments);
      const projectId = decodeURIComponent(args.project_id);
      const effectiveProjectId = getEffectiveProjectId(projectId);
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}`
      );

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
        method: "PUT",
        body: JSON.stringify({ default_branch: args.default_branch }),
      });

      await handleGitLabError(response);
      const data = await response.json();
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "updated",
              default_branch: args.default_branch,
              project: redactSensitiveGitLabFields(data),
            }),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
