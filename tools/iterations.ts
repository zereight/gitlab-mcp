/**
 * Iteration tools: the group and project iteration and iteration cadence tool handlers,
 * and the GitLab REST and GraphQL helpers only they call.
 *
 * index.ts hands over the request plumbing these handlers use once, with
 * configureIterationTools(): the shared auth-retry fetch, GitLab error handling, project
 * path resolution, the GraphQL client and the strict project scope guard. The fetch is read
 * at call time, since auth/session-store.ts reassigns its exported `fetch` binding when the
 * cookie file is loaded, changed or removed.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  CreateGroupIterationCadenceSchema,
  CreateGroupIterationSchema,
  DeleteGroupIterationCadenceSchema,
  DeleteGroupIterationSchema,
  GetGroupIterationSchema,
  GroupIteration,
  GroupIterationCadence,
  ListGroupIterationCadencesSchema,
  ListGroupIterationsSchema,
  ListProjectIterationsSchema,
  UpdateGroupIterationCadenceSchema,
  UpdateGroupIterationSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { GROUP_NOT_FOUND_HINT, withRecoveryHint } from "../utils/error-hints.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface IterationToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  rejectIfStrictProjectScope: (toolName: string) => void;
  /** index.ts's executeGraphQL, used by every iteration and cadence GraphQL call. */
  executeGraphQL: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
  /** index.ts's resolveProjectOrGroupPath, used to turn a group_id into a GraphQL fullPath. */
  resolveProjectOrGroupPath: (
    projectId: string,
    callerArg?: "project_id" | "group_id"
  ) => Promise<{ path: string; kind: "project" | "group" }>;
}

let deps: IterationToolDeps | undefined;

export function configureIterationTools(next: IterationToolDeps): void {
  deps = next;
}

function requireDeps(): IterationToolDeps {
  if (!deps) {
    throw new Error("Iteration tools used before configureIterationTools()");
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

function executeGraphQL<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  return requireDeps().executeGraphQL<T>(query, variables);
}

function resolveProjectOrGroupPath(
  projectId: string,
  callerArg?: "project_id" | "group_id"
): Promise<{ path: string; kind: "project" | "group" }> {
  return requireDeps().resolveProjectOrGroupPath(projectId, callerArg);
}

/**
 * list group iterations
 *
 * @param {string} groupId
 * @param {Omit<ListGroupIterationsOptions, "group_id">} options
 * @returns {Promise<GetIt[]>}
 */
async function listGroupIterations(
  groupId: string,
  options: Omit<z.infer<typeof ListGroupIterationsSchema>, "group_id"> = {}
): Promise<GroupIteration[]> {
  groupId = decodeURIComponent(groupId);
  const url = new URL(
    `${getEffectiveApiUrl()}/groups/${encodeGitLabPathSegment(groupId)}/iterations`
  );
  return fetchIterations(url, options);
}

/**
 * list project iterations (REST GET /projects/:id/iterations): the project's group
 * iterations, with the same filters as the group endpoint.
 */
async function listProjectIterations(
  projectId: string,
  options: Omit<z.infer<typeof ListProjectIterationsSchema>, "project_id"> = {}
): Promise<GroupIteration[]> {
  projectId = decodeURIComponent(projectId);
  const url = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(getEffectiveProjectId(projectId))}/iterations`
  );
  return fetchIterations(url, options);
}

async function fetchIterations(
  url: URL,
  options: Omit<z.infer<typeof ListGroupIterationsSchema>, "group_id">
): Promise<GroupIteration[]> {
  // クエリパラメータの追加
  if (options.state) url.searchParams.append("state", options.state);
  if (options.search) url.searchParams.append("search", options.search);
  if (options.search_in) url.searchParams.append("in", options.search_in.join(","));
  if (options.include_ancestors !== undefined)
    url.searchParams.append("include_ancestors", options.include_ancestors.toString());
  if (options.include_descendants !== undefined)
    url.searchParams.append("include_descendants", options.include_descendants.toString());
  if (options.updated_before) url.searchParams.append("updated_before", options.updated_before);
  if (options.updated_after) url.searchParams.append("updated_after", options.updated_after);
  if (options.page) url.searchParams.append("page", options.page.toString());
  if (options.per_page) url.searchParams.append("per_page", options.per_page.toString());

  const response = await fetch(url.toString(), getFetchConfig());

  if (!response.ok) {
    await handleGitLabError(response);
  }

  const data = await response.json();
  return z.array(GroupIteration).parse(data);
}

const ITERATION_GID_PREFIX = "gid://gitlab/Iteration/";

function normalizeIterationLookupId(iterationId: string): {
  targetId: string;
  isGraphqlGid: boolean;
} {
  const decoded = decodeURIComponent(iterationId);
  const isGraphqlGid = decoded.startsWith(ITERATION_GID_PREFIX);
  return {
    targetId: isGraphqlGid ? decoded.slice(ITERATION_GID_PREFIX.length) : decoded,
    isGraphqlGid,
  };
}

function selectGroupIterationMatch(
  idMatch: GroupIteration | undefined,
  iidMatch: GroupIteration | undefined,
  iterationId: string,
  groupId: string
): GroupIteration {
  if (idMatch && iidMatch && idMatch.id !== iidMatch.id) {
    throw new ToolInputError(`Group iteration ${iterationId} is ambiguous in group ${groupId}`);
  }
  if (idMatch) return idMatch;
  if (iidMatch) return iidMatch;
  throw new ToolInputError(`Group iteration ${iterationId} was not found in group ${groupId}`);
}

async function getGroupIteration(groupId: string, iterationId: string): Promise<GroupIteration> {
  const { targetId, isGraphqlGid } = normalizeIterationLookupId(iterationId);
  let idMatch: GroupIteration | undefined;
  let iidMatch: GroupIteration | undefined;

  for (let page = 1; ; page += 1) {
    const iterations = await listGroupIterations(groupId, {
      state: "all",
      include_ancestors: false,
      page,
      per_page: 100,
    });
    for (const iteration of iterations) {
      if (iteration.id === targetId) {
        idMatch = iteration;
      } else if (!isGraphqlGid && iteration.iid === targetId) {
        iidMatch = iteration;
      }
    }
    // A GID matches only the primary id, so later pages cannot change the result.
    if (iterations.length < 100 || (isGraphqlGid && idMatch)) break;
  }

  if (isGraphqlGid) {
    if (idMatch) return idMatch;
    throw new ToolInputError(`Group iteration ${iterationId} was not found in group ${groupId}`);
  }

  return selectGroupIterationMatch(idMatch, iidMatch, iterationId, groupId);
}

async function updateGroupIteration(
  groupId: string,
  iterationId: string,
  options: Omit<z.infer<typeof UpdateGroupIterationSchema>, "group_id" | "iteration_id">
): Promise<GroupIteration> {
  if (
    options.title === undefined &&
    options.description === undefined &&
    options.start_date === undefined &&
    options.due_date === undefined
  ) {
    throw new ToolInputError("Provide at least one iteration field to update");
  }

  const current = await getGroupIteration(groupId, iterationId);
  const input: Record<string, unknown> = {
    groupPath: await resolveGroupPath(groupId),
    id: `${ITERATION_GID_PREFIX}${current.id}`,
  };

  if (options.title !== undefined) input.title = options.title;
  if (options.description !== undefined) input.description = options.description;
  if (options.start_date !== undefined) input.startDate = options.start_date;
  if (options.due_date !== undefined) input.dueDate = options.due_date;

  const mutation = `
    mutation UpdateGroupIteration($input: UpdateIterationInput!) {
      updateIteration(input: $input) {
        iteration { id }
        errors
      }
    }
  `;
  const data = await executeGraphQL<{
    updateIteration: { iteration: { id: string } | null; errors: string[] };
  }>(mutation, { input });
  const result = data.updateIteration;

  if (result.errors.length > 0) {
    throw new ToolInputError(`Failed to update group iteration: ${result.errors.join(", ")}`);
  }
  if (!result.iteration) {
    throw new ToolInputError("Failed to update group iteration: GitLab returned no iteration");
  }

  return getGroupIteration(groupId, `${ITERATION_GID_PREFIX}${current.id}`);
}

const ITERATION_CADENCE_GID_PREFIX = "gid://gitlab/Iterations::Cadence/";

function normalizeIterationCadenceId(cadenceId: string): string {
  const decoded = decodeURIComponent(cadenceId);
  return decoded.startsWith("gid://") ? decoded : `${ITERATION_CADENCE_GID_PREFIX}${decoded}`;
}

async function resolveGroupPath(groupId: string): Promise<string> {
  const groupReference = /^group:/i.test(groupId) ? groupId : `group:${groupId}`;
  const { path } = await resolveProjectOrGroupPath(groupReference, "group_id");
  return path;
}

/**
 * Create a group iteration with GraphQL iterationCreate. Fields map one-to-one onto the
 * mutation input; GitLab validates them (for example, which cadence the iteration needs).
 */
async function createGroupIteration(
  groupId: string,
  options: Omit<z.infer<typeof CreateGroupIterationSchema>, "group_id">
): Promise<GroupIteration> {
  const input: Record<string, unknown> = { groupPath: await resolveGroupPath(groupId) };
  if (options.title !== undefined) input.title = options.title;
  if (options.description !== undefined) input.description = options.description;
  if (options.start_date !== undefined) input.startDate = options.start_date;
  if (options.due_date !== undefined) input.dueDate = options.due_date;
  if (options.iterations_cadence_id !== undefined) {
    input.iterationsCadenceId = normalizeIterationCadenceId(options.iterations_cadence_id);
  }

  const mutation = `
    mutation CreateGroupIteration($input: iterationCreateInput!) {
      iterationCreate(input: $input) {
        iteration { id }
        errors
      }
    }
  `;
  const data = await executeGraphQL<{
    iterationCreate: { iteration: { id: string } | null; errors: string[] };
  }>(mutation, { input });
  const result = data.iterationCreate;

  if (result.errors.length > 0) {
    throw new Error(`Failed to create group iteration: ${result.errors.join(", ")}`);
  }
  if (!result.iteration) {
    throw new Error("Failed to create group iteration: GitLab returned no iteration");
  }

  return getGroupIteration(groupId, result.iteration.id);
}

/** Delete a group iteration with GraphQL iterationDelete; it accepts an ID, IID, or GID. */
async function deleteGroupIteration(groupId: string, iterationId: string): Promise<void> {
  const current = await getGroupIteration(groupId, iterationId);
  const mutation = `
    mutation DeleteGroupIteration($id: IterationID!) {
      iterationDelete(input: { id: $id }) {
        errors
      }
    }
  `;
  const data = await executeGraphQL<{ iterationDelete: { errors: string[] } }>(mutation, {
    id: `${ITERATION_GID_PREFIX}${current.id}`,
  });
  if (data.iterationDelete.errors.length > 0) {
    throw new Error(`Failed to delete group iteration: ${data.iterationDelete.errors.join(", ")}`);
  }
}

const ITERATION_CADENCE_FIELDS = `
  id title description automatic active startDate
  durationInWeeks iterationsInAdvance rollOver
`;

type IterationCadenceNode = {
  id: string;
  title: string;
  description?: string | null;
  automatic?: boolean | null;
  active?: boolean | null;
  startDate?: string | null;
  durationInWeeks?: number | null;
  iterationsInAdvance?: number | null;
  rollOver?: boolean | null;
};

function toGroupIterationCadence(node: IterationCadenceNode): GroupIterationCadence {
  return GroupIterationCadence.parse({
    id: node.id,
    title: node.title,
    description: node.description,
    automatic: node.automatic,
    active: node.active,
    start_date: node.startDate,
    duration_in_weeks: node.durationInWeeks,
    iterations_in_advance: node.iterationsInAdvance,
    roll_over: node.rollOver,
  });
}

/**
 * List a group's iteration cadences through GraphQL; GitLab has no REST endpoint for them.
 * Returned IDs are cadence GIDs, accepted as-is by the other iteration and cadence tools.
 */
async function listGroupIterationCadences(
  groupId: string,
  options: Omit<z.infer<typeof ListGroupIterationCadencesSchema>, "group_id"> = {}
): Promise<GroupIterationCadence[]> {
  const groupPath = await resolveGroupPath(groupId);

  const query = `
    query GroupIterationCadences(
      $fullPath: ID!
      $id: IterationsCadenceID
      $automatic: Boolean
      $active: Boolean
      $durationInWeeks: Int
      $title: String
      $includeAncestorGroups: Boolean
      $after: String
    ) {
      group(fullPath: $fullPath) {
        iterationCadences(
          id: $id
          automatic: $automatic
          active: $active
          durationInWeeks: $durationInWeeks
          title: $title
          includeAncestorGroups: $includeAncestorGroups
          first: 100
          after: $after
        ) {
          nodes { ${ITERATION_CADENCE_FIELDS} }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  `;

  const cadences: GroupIterationCadence[] = [];
  let after: string | undefined;
  do {
    const data = await executeGraphQL<{
      group: {
        iterationCadences: {
          nodes: IterationCadenceNode[];
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      } | null;
    }>(query, {
      fullPath: groupPath,
      id: options.id !== undefined ? normalizeIterationCadenceId(options.id) : undefined,
      automatic: options.automatic,
      active: options.active,
      durationInWeeks: options.duration_in_weeks,
      title: options.title,
      includeAncestorGroups: options.include_ancestor_groups,
      after,
    });

    if (!data.group) {
      throw new ToolInputError(
        withRecoveryHint(`Group ${groupPath} was not found`, GROUP_NOT_FOUND_HINT)
      );
    }

    const { nodes, pageInfo } = data.group.iterationCadences;
    cadences.push(...nodes.map(toGroupIterationCadence));
    after = pageInfo.hasNextPage && pageInfo.endCursor ? pageInfo.endCursor : undefined;
  } while (after);

  return cadences;
}

type IterationCadenceFieldOptions = Omit<
  z.infer<typeof UpdateGroupIterationCadenceSchema>,
  "iteration_cadence_id"
>;

/** Map the snake_case cadence fields onto the GraphQL cadence input, dropping unset ones. */
function toIterationCadenceInput(options: IterationCadenceFieldOptions): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (options.title !== undefined) input.title = options.title;
  if (options.description !== undefined) input.description = options.description;
  if (options.automatic !== undefined) input.automatic = options.automatic;
  if (options.active !== undefined) input.active = options.active;
  if (options.duration_in_weeks !== undefined) input.durationInWeeks = options.duration_in_weeks;
  if (options.iterations_in_advance !== undefined) {
    input.iterationsInAdvance = options.iterations_in_advance;
  }
  if (options.start_date !== undefined) input.startDate = options.start_date;
  if (options.roll_over !== undefined) input.rollOver = options.roll_over;
  return input;
}

/** Create a group iteration cadence with GraphQL iterationCadenceCreate. */
async function createGroupIterationCadence(
  groupId: string,
  options: Omit<z.infer<typeof CreateGroupIterationCadenceSchema>, "group_id">
): Promise<GroupIterationCadence> {
  const input = {
    groupPath: await resolveGroupPath(groupId),
    ...toIterationCadenceInput(options),
  };
  const mutation = `
    mutation CreateGroupIterationCadence($input: IterationCadenceCreateInput!) {
      iterationCadenceCreate(input: $input) {
        iterationCadence { ${ITERATION_CADENCE_FIELDS} }
        errors
      }
    }
  `;
  const data = await executeGraphQL<{
    iterationCadenceCreate: { iterationCadence: IterationCadenceNode | null; errors: string[] };
  }>(mutation, { input });
  const result = data.iterationCadenceCreate;

  if (result.errors.length > 0) {
    throw new Error(`Failed to create iteration cadence: ${result.errors.join(", ")}`);
  }
  if (!result.iterationCadence) {
    throw new Error("Failed to create iteration cadence: GitLab returned no cadence");
  }
  return toGroupIterationCadence(result.iterationCadence);
}

/** Update an iteration cadence with GraphQL iterationCadenceUpdate. */
async function updateGroupIterationCadence(
  cadenceId: string,
  options: IterationCadenceFieldOptions
): Promise<GroupIterationCadence> {
  const fields = toIterationCadenceInput(options);
  if (Object.keys(fields).length === 0) {
    throw new ToolInputError("Provide at least one iteration cadence field to update");
  }

  const mutation = `
    mutation UpdateGroupIterationCadence($input: IterationCadenceUpdateInput!) {
      iterationCadenceUpdate(input: $input) {
        iterationCadence { ${ITERATION_CADENCE_FIELDS} }
        errors
      }
    }
  `;
  const data = await executeGraphQL<{
    iterationCadenceUpdate: { iterationCadence: IterationCadenceNode | null; errors: string[] };
  }>(mutation, { input: { id: normalizeIterationCadenceId(cadenceId), ...fields } });
  const result = data.iterationCadenceUpdate;

  if (result.errors.length > 0) {
    throw new Error(`Failed to update iteration cadence: ${result.errors.join(", ")}`);
  }
  if (!result.iterationCadence) {
    throw new Error("Failed to update iteration cadence: GitLab returned no cadence");
  }
  return toGroupIterationCadence(result.iterationCadence);
}

/** Delete an iteration cadence with GraphQL iterationCadenceDestroy. */
async function deleteGroupIterationCadence(cadenceId: string): Promise<void> {
  const mutation = `
    mutation DeleteGroupIterationCadence($id: IterationsCadenceID!) {
      iterationCadenceDestroy(input: { id: $id }) {
        errors
      }
    }
  `;
  const data = await executeGraphQL<{ iterationCadenceDestroy: { errors: string[] } }>(mutation, {
    id: normalizeIterationCadenceId(cadenceId),
  });
  if (data.iterationCadenceDestroy.errors.length > 0) {
    throw new Error(
      `Failed to delete iteration cadence: ${data.iterationCadenceDestroy.errors.join(", ")}`
    );
  }
}

export interface IterationToolCallParams {
  name: string;
  arguments: unknown;
}

export interface IterationToolResult {
  content: Array<{ type: "text"; text: string }>;
}

export async function handleIterationToolCall(
  params: IterationToolCallParams
): Promise<IterationToolResult> {
  switch (params.name) {
    case "list_group_iterations": {
      rejectIfStrictProjectScope("list_group_iterations");
      const args = ListGroupIterationsSchema.parse(params.arguments);
      const iterations = await listGroupIterations(args.group_id, args);
      return {
        content: [{ type: "text", text: JSON.stringify(iterations) }],
      };
    }

    case "get_group_iteration": {
      rejectIfStrictProjectScope("get_group_iteration");
      const args = GetGroupIterationSchema.parse(params.arguments);
      const iteration = await getGroupIteration(args.group_id, args.iteration_id);
      return {
        content: [{ type: "text", text: JSON.stringify(iteration) }],
      };
    }

    case "update_group_iteration": {
      rejectIfStrictProjectScope("update_group_iteration");
      const args = UpdateGroupIterationSchema.parse(params.arguments);
      const { group_id, iteration_id, ...options } = args;
      const iteration = await updateGroupIteration(group_id, iteration_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(iteration) }],
      };
    }

    case "create_group_iteration": {
      rejectIfStrictProjectScope("create_group_iteration");
      const args = CreateGroupIterationSchema.parse(params.arguments);
      const { group_id, ...options } = args;
      const iteration = await createGroupIteration(group_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(iteration) }],
      };
    }

    case "list_group_iteration_cadences": {
      rejectIfStrictProjectScope("list_group_iteration_cadences");
      const args = ListGroupIterationCadencesSchema.parse(params.arguments);
      const { group_id, ...options } = args;
      const cadences = await listGroupIterationCadences(group_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(cadences) }],
      };
    }

    case "delete_group_iteration": {
      rejectIfStrictProjectScope("delete_group_iteration");
      const { group_id, iteration_id } = DeleteGroupIterationSchema.parse(params.arguments);
      await deleteGroupIteration(group_id, iteration_id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { status: "success", message: "Group iteration deleted successfully" },
              null,
              2
            ),
          },
        ],
      };
    }

    case "list_project_iterations": {
      const { project_id, ...options } = ListProjectIterationsSchema.parse(params.arguments);
      const iterations = await listProjectIterations(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(iterations) }],
      };
    }

    case "create_group_iteration_cadence": {
      rejectIfStrictProjectScope("create_group_iteration_cadence");
      const { group_id, ...options } = CreateGroupIterationCadenceSchema.parse(params.arguments);
      const cadence = await createGroupIterationCadence(group_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(cadence) }],
      };
    }

    case "update_group_iteration_cadence": {
      rejectIfStrictProjectScope("update_group_iteration_cadence");
      const { iteration_cadence_id, ...options } = UpdateGroupIterationCadenceSchema.parse(
        params.arguments
      );
      const cadence = await updateGroupIterationCadence(iteration_cadence_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(cadence) }],
      };
    }

    case "delete_group_iteration_cadence": {
      rejectIfStrictProjectScope("delete_group_iteration_cadence");
      const { iteration_cadence_id } = DeleteGroupIterationCadenceSchema.parse(params.arguments);
      await deleteGroupIterationCadence(iteration_cadence_id);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { status: "success", message: "Iteration cadence deleted successfully" },
              null,
              2
            ),
          },
        ],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
