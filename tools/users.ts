/**
 * User & member tools: the user lookup, current user, and project/group member listing
 * tool handlers (list_project_members, list_group_members, get_users, get_user, whoami),
 * plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab error
 * handling, effective project ID resolution, strict project-scope rejection, and the 403
 * user-scope error helper) and hands it over once with configureUserTools(). The fetch is
 * read at call time, since auth/session-store.ts reassigns its exported `fetch` binding
 * when the cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  GetUserSchema,
  GetUsersSchema,
  GitLabCurrentUserSchema,
  type GitLabProjectMember,
  GitLabProjectMemberSchema,
  type GitLabUser,
  GitLabUserFullSchema,
  GitLabUserSchema,
  type GitLabUsersResponse,
  GitLabUsersResponseSchema,
  type ListGroupMembersOptions,
  ListGroupMembersSchema,
  type ListProjectMembersOptions,
  ListProjectMembersSchema,
  WhoAmISchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface UserToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  rejectIfStrictProjectScope: (toolName: string) => void;
  throwUserApiScopeErrorUnlessRateLimitedAsync: (response: UndiciResponse) => Promise<void>;
}

let deps: UserToolDeps | undefined;

export function configureUserTools(next: UserToolDeps): void {
  deps = next;
}

function requireDeps(): UserToolDeps {
  if (!deps) {
    throw new Error("User tools used before configureUserTools()");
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

function rejectIfStrictProjectScope(toolName: string): void {
  requireDeps().rejectIfStrictProjectScope(toolName);
}

function throwUserApiScopeErrorUnlessRateLimitedAsync(response: UndiciResponse): Promise<void> {
  return requireDeps().throwUserApiScopeErrorUnlessRateLimitedAsync(response);
}

export interface UserToolCallParams {
  name: string;
  arguments: unknown;
}

export interface UserToolResult {
  content: Array<{ type: "text"; text: string }>;
}

/**
 * Get a single user from GitLab.
 *
 * @param {string} username - The username to look up
 * @returns {Promise<GitLabUser | null>} The user data, or null when GitLab has no such user.
 * HTTP and response-shape errors are thrown so the tool call reports them as errors.
 */
async function getUser(username: string): Promise<GitLabUser | null> {
  const url = new URL(`${getEffectiveApiUrl()}/users`);
  url.searchParams.append("username", username);

  const response = await fetch(url.toString(), {
    ...getFetchConfig(),
  });

  await handleGitLabError(response);

  // GitLab returns an array of the users that match the username; an empty array means
  // no such user. Any other shape is a failed lookup, not a missing user, so it throws.
  const users = z.array(z.looseObject({ username: z.string() })).parse(await response.json());

  // GitLab usernames are looked up case-insensitively ("Username search is
  // case-insensitive" in the Users API docs) and returned in their stored spelling.
  const wanted = username.toLowerCase();
  const exactMatch = users.find(user => user.username.toLowerCase() === wanted);
  return exactMatch ? GitLabUserSchema.parse(exactMatch) : null;
}

/**
 * Get multiple users from GitLab.
 */
async function getUsers(usernames: string[]): Promise<GitLabUsersResponse> {
  const users: Record<string, GitLabUser | null> = {};

  // Process usernames sequentially to avoid rate limiting
  for (const username of usernames) {
    users[username] = await getUser(username);
  }

  return GitLabUsersResponseSchema.parse(users);
}

/**
 * List members of a GitLab project.
 */
async function listProjectMembers(
  projectId: string,
  options: Omit<ListProjectMembersOptions, "project_id"> = {}
): Promise<GitLabProjectMember[]> {
  projectId = decodeURIComponent(projectId);
  const effectiveProjectId = getEffectiveProjectId(projectId);
  const membersPath = options.include_inheritance ? "members/all" : "members";
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}/${membersPath}`
  );

  // Add query parameters
  if (options.query) url.searchParams.append("query", options.query);
  if (options.user_ids) {
    options.user_ids.forEach(id => url.searchParams.append("user_ids[]", id.toString()));
  }
  if (options.skip_users) {
    options.skip_users.forEach(id => url.searchParams.append("skip_users[]", id.toString()));
  }
  if (options.per_page) url.searchParams.append("per_page", options.per_page.toString());
  if (options.page) url.searchParams.append("page", options.page.toString());

  const response = await fetch(url.toString(), getFetchConfig());

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabProjectMemberSchema).parse(data);
}

/**
 * List members of a GitLab group.
 */
async function listGroupMembers(
  groupId: string,
  options: Omit<ListGroupMembersOptions, "group_id"> = {}
): Promise<GitLabProjectMember[]> {
  groupId = decodeURIComponent(groupId);
  const membersPath = options.include_inheritance ? "members/all" : "members";
  const url = new URL(
    `${getEffectiveApiUrl()}/groups/${encodeGitLabPathSegment(groupId)}/${membersPath}`
  );

  if (options.query) url.searchParams.append("query", options.query);
  if (options.user_ids) {
    options.user_ids.forEach(id => url.searchParams.append("user_ids[]", id.toString()));
  }
  if (options.skip_users) {
    options.skip_users.forEach(id => url.searchParams.append("skip_users[]", id.toString()));
  }
  if (options.per_page) url.searchParams.append("per_page", options.per_page.toString());
  if (options.page) url.searchParams.append("page", options.page.toString());

  const response = await fetch(url.toString(), getFetchConfig());

  await handleGitLabError(response);
  const data = await response.json();
  return z.array(GitLabProjectMemberSchema).parse(data);
}

export async function handleUserToolCall(params: UserToolCallParams): Promise<UserToolResult> {
  switch (params.name) {
    case "list_project_members": {
      const args = ListProjectMembersSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const members = await listProjectMembers(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(members) }],
      };
    }

    case "list_group_members": {
      rejectIfStrictProjectScope("list_group_members");
      const args = ListGroupMembersSchema.parse(params.arguments);
      const { group_id, ...options } = args;
      const members = await listGroupMembers(group_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(members) }],
      };
    }

    case "get_users": {
      const args = GetUsersSchema.parse(params.arguments);
      const usersMap = await getUsers(args.usernames);

      return {
        content: [{ type: "text", text: JSON.stringify(usersMap) }],
      };
    }

    case "get_user": {
      const args = GetUserSchema.parse(params.arguments);
      const url = new URL(`${getEffectiveApiUrl()}/users/${encodeGitLabPathSegment(args.user_id)}`);

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = await response.json();
      const user = GitLabUserFullSchema.parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(user) }],
      };
    }

    case "whoami": {
      WhoAmISchema.parse(params.arguments ?? {});
      const url = new URL(`${getEffectiveApiUrl()}/user`);

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      if (response.status === 403) {
        await throwUserApiScopeErrorUnlessRateLimitedAsync(response);
      }

      await handleGitLabError(response);
      const data = await response.json();
      const user = GitLabCurrentUserSchema.parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(user) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
