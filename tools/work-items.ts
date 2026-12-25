/**
 * Work item and timeline event tools: the work-item and incident-timeline tool
 * handlers (get, list, create, update, convert, statuses, custom fields, move,
 * notes, timeline events), plus the GitLab API helpers only they call.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch,
 * GitLab error handling, effective project ID resolution, GraphQL executor, and
 * GraphQL endpoint lookup) and hands it over once with configureWorkItemTools().
 * The fetch is read at call time, since auth/session-store.ts reassigns its
 * exported `fetch` binding when the cookie file is loaded, changed or removed.
 *
 * resolveWorkItemGID and resolveProjectOrGroupPath are also used by other
 * extracted modules (emoji-reactions and iterations). index.ts passes those
 * exported functions through as deps so the lookup logic is not duplicated.
 */
import type { Response as UndiciResponse } from "undici";
import type { FetchFn } from "../auth-retry.js";
import {
  ConvertWorkItemTypeSchema,
  CreateTimelineEventSchema,
  CreateWorkItemNoteSchema,
  CreateWorkItemSchema,
  GetTimelineEventsSchema,
  GetWorkItemSchema,
  ListCustomFieldDefinitionsSchema,
  ListWorkItemNotesSchema,
  ListWorkItemStatusesSchema,
  ListWorkItemsSchema,
  MoveWorkItemSchema,
  UpdateWorkItemSchema,
} from "../schemas.js";
import {
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../server/gitlab-request-context.js";
import { PROJECT_NOT_FOUND_HINT, withRecoveryHint } from "../utils/error-hints.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";
import {
  createUnsupportedWidgetSelections,
  mergeUnsupportedWidgetSelections,
  parseUnsupportedWidgetSelections,
  pruneUnsupportedWidgetSelections,
  type UnsupportedWidgetSelections,
} from "../utils/work-item-widget-compat.js";

export interface WorkItemToolDeps {
  /** The shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  handleGitLabErrorWithNotFoundHint: (response: UndiciResponse, hint: string) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
  executeGraphQL: <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;
  /** GraphQL endpoint for the effective API URL; used as the CE widget-compat cache key. */
  getGraphQLUrl: () => string;
}

let deps: WorkItemToolDeps | undefined;

export function configureWorkItemTools(next: WorkItemToolDeps): void {
  deps = next;
}

function requireDeps(): WorkItemToolDeps {
  if (!deps) {
    throw new Error("Work item tools used before configureWorkItemTools()");
  }
  return deps;
}

const fetch: FetchFn = (input, init) => requireDeps().getFetch()(input, init);

function handleGitLabError(response: UndiciResponse): Promise<void> {
  return requireDeps().handleGitLabError(response);
}

function handleGitLabErrorWithNotFoundHint(response: UndiciResponse, hint: string): Promise<void> {
  return requireDeps().handleGitLabErrorWithNotFoundHint(response, hint);
}

function getEffectiveProjectId(projectId: string): string {
  return requireDeps().getEffectiveProjectId(projectId);
}

function executeGraphQL<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  return requireDeps().executeGraphQL<T>(query, variables);
}

function getGraphQLUrl(): string {
  return requireDeps().getGraphQLUrl();
}

export interface WorkItemToolCallParams {
  name: string;
  arguments: unknown;
}

export interface WorkItemToolResult {
  content: Array<{ type: "text"; text: string }>;
}

// Next-step hints for lookups that found nothing (see withRecoveryHint).
const WORK_ITEM_NOT_FOUND_HINT =
  "check project_id and the work item iid (the #number shown in GitLab, not the global ID).";
const WORK_ITEM_TYPE_NOT_FOUND_HINT =
  "this project does not offer that work item type (some types need a higher GitLab tier or are turned off); use another type, such as issue or task.";

// Work item widget types/fields the instance lacks, keyed by GraphQL endpoint.
// Filled only after a validation error, so Premium/Ultimate sends queries unchanged.
const unsupportedWorkItemSelections = new Map<string, UnsupportedWidgetSelections>();

// GitLab reports at most five validation errors per response (validate_max_errors 5);
// get_work_item selects about a dozen Premium-only widget types and fields, so CE
// needs a few rounds before the document validates.
const MAX_WORK_ITEM_QUERY_RETRIES = 5;

/**
 * executeGraphQL for work item documents whose `... on WorkItemWidget*` fragments
 * exist only on Premium/Ultimate or newer GitLab (#959). When GitLab rejects the
 * document because a widget type or field does not exist there, drop that selection
 * and retry. The failure is static validation, so nothing ran yet and retrying a
 * mutation is safe. Removals are remembered per endpoint so later calls skip the
 * extra round trip.
 */
async function executeWorkItemGraphQL<T = any>(
  query: string,
  variables: Record<string, any> = {}
): Promise<T> {
  const endpoint = getGraphQLUrl();
  const known = unsupportedWorkItemSelections.get(endpoint);
  let current = known ? pruneUnsupportedWidgetSelections(query, known) : query;

  for (let retries = 0; ; retries++) {
    try {
      return await executeGraphQL<T>(current, variables);
    } catch (error) {
      const found = error instanceof Error ? parseUnsupportedWidgetSelections(error.message) : null;
      if (!found || retries >= MAX_WORK_ITEM_QUERY_RETRIES) throw error;

      const pruned = pruneUnsupportedWidgetSelections(current, found);
      if (pruned === current) throw error;

      const remembered = unsupportedWorkItemSelections.get(endpoint);
      if (remembered) {
        mergeUnsupportedWidgetSelections(remembered, found);
      } else {
        const fresh = createUnsupportedWidgetSelections();
        mergeUnsupportedWidgetSelections(fresh, found);
        unsupportedWorkItemSelections.set(endpoint, fresh);
      }
      current = pruned;
    }
  }
}

/**
 * Resolve a namespace path and issue IID to a work item GraphQL GID.
 */
export async function resolveWorkItemGID(
  projectId: string,
  issueIid: number
): Promise<{
  workItemGID: string;
  projectPath: string;
  namespaceKind: "project" | "group";
}> {
  const { path: projectPath, kind: namespaceKind } = await resolveProjectOrGroupPath(projectId);

  // Resolve work item GID via GraphQL
  const data = await executeGraphQL<{
    namespace: { workItem: { id: string } | null };
  }>(
    `query($path: ID!, $iid: String!) {
      namespace(fullPath: $path) {
        workItem(iid: $iid) {
          id
        }
      }
    }`,
    { path: projectPath, iid: String(issueIid) }
  );

  if (!data.namespace?.workItem?.id) {
    throw new ToolInputError(
      withRecoveryHint(
        `Work item #${issueIid} not found in namespace ${projectPath}`,
        WORK_ITEM_NOT_FOUND_HINT
      )
    );
  }

  return { workItemGID: data.namespace.workItem.id, projectPath, namespaceKind };
}

/**
 * Resolve label names and usernames to GitLab GIDs in a single GraphQL call.
 */
async function resolveNamesToIds(
  projectPath: string,
  namespaceKind: "project" | "group",
  labelNames?: string[],
  usernames?: string[]
): Promise<{ labelIds: string[]; userIds: string[] }> {
  if (!labelNames?.length && !usernames?.length) {
    return { labelIds: [], userIds: [] };
  }

  labelNames ??= [];
  usernames ??= [];

  const labelVars = Object.fromEntries(labelNames.map((name, i) => [`l${i}`, name]));
  // One alias per label — exact title match via the `title` argument, includes ancestor
  // group labels, single round trip with no pagination needed.
  const varDefs = labelNames.map((_, i) => `$l${i}: String!`).join(", ");
  const aliases = labelNames
    .map(
      (_, i) =>
        `l${i}: labels(title: $l${i}, includeAncestorGroups: true, first: 1) { nodes { id } }`
    )
    .join(" ");
  const rootField = namespaceKind === "group" ? "group" : "project";

  const data = await executeGraphQL<{
    project?: { [alias: string]: { nodes: Array<{ id: string }> } } | null;
    group?: { [alias: string]: { nodes: Array<{ id: string }> } } | null;
    users: { nodes: Array<{ id: string; username: string }> };
  }>(
    `query($path: ID!, $usernames: [String!]!${varDefs ? `, ${varDefs}` : ""}) {
      ${rootField}(fullPath: $path) { ${aliases || "__typename"} }
      users(usernames: $usernames) { nodes { id username } }
    }`,
    { path: projectPath, usernames, ...labelVars }
  );
  const labelNamespace = namespaceKind === "group" ? data.group : data.project;

  if (!labelNamespace) {
    throw new ToolInputError(
      withRecoveryHint(
        `Namespace '${projectPath}' not found or inaccessible`,
        "check project_id (numeric ID, group%2Fproject, or group:<path> for a group) and that the token can read it."
      )
    );
  }

  const labelIds = labelNames.map((name, i) => {
    const nodes = labelNamespace[`l${i}`]?.nodes;
    if (!nodes?.length) {
      throw new ToolInputError(
        withRecoveryHint(
          `Label '${name}' not found in namespace`,
          namespaceKind === "group"
            ? "use an existing group label title, or create a group label in GitLab first."
            : "use an existing label title (list_labels shows them), or create it first with create_label."
        )
      );
    }
    return nodes[0].id;
  });
  const userIds = usernames.map(name => {
    const user = data.users.nodes.find(u => u.username === name);
    if (!user) {
      throw new ToolInputError(
        withRecoveryHint(
          `User '${name}' not found`,
          "pass the GitLab username without a leading @; get_users looks usernames up."
        )
      );
    }
    return user.id;
  });
  return { labelIds, userIds };
}

// --- Work item type conversion ---

/**
 * Map user-facing type names to GitLab WorkItemType names for GraphQL queries.
 */
const WORK_ITEM_TYPE_NAMES: Record<string, string> = {
  issue: "Issue",
  task: "Task",
  incident: "Incident",
  test_case: "Test Case",
  epic: "Epic",
  key_result: "Key Result",
  objective: "Objective",
  requirement: "Requirement",
  ticket: "Ticket",
};

/**
 * Get the GraphQL GID for a work item type by querying the project's available types.
 */
async function resolveWorkItemTypeGID(projectPath: string, typeName: string): Promise<string> {
  const targetName = WORK_ITEM_TYPE_NAMES[typeName];
  if (!targetName) {
    throw new ToolInputError(
      withRecoveryHint(
        `Unknown work item type: ${typeName}`,
        `use one of: ${Object.keys(WORK_ITEM_TYPE_NAMES).join(", ")}.`
      )
    );
  }

  const data = await executeGraphQL<{
    namespace: { workItemTypes: { nodes: Array<{ id: string; name: string }> } };
  }>(
    `query($path: ID!) {
      namespace(fullPath: $path) {
        workItemTypes {
          nodes {
            id
            name
          }
        }
      }
    }`,
    { path: projectPath }
  );

  const typeNode = data.namespace?.workItemTypes?.nodes?.find(n => n.name === targetName);
  if (!typeNode) {
    throw new ToolInputError(
      withRecoveryHint(
        `Work item type '${targetName}' not found in project ${projectPath}`,
        WORK_ITEM_TYPE_NOT_FOUND_HINT
      )
    );
  }
  return typeNode.id;
}

/**
 * Convert an issue to a different work item type using GraphQL.
 */
async function convertIssueType(
  projectId: string,
  issueIid: number,
  newType: string
): Promise<{ id: string; type: string }> {
  const { workItemGID, projectPath } = await resolveWorkItemGID(projectId, issueIid);
  const workItemTypeGID = await resolveWorkItemTypeGID(projectPath, newType);

  const data = await executeGraphQL<{
    workItemConvert: {
      workItem: { id: string; workItemType: { name: string } } | null;
      errors: string[];
    };
  }>(
    `mutation($id: WorkItemID!, $typeId: WorkItemsTypeID!) {
      workItemConvert(input: { id: $id, workItemTypeId: $typeId }) {
        workItem {
          id
          workItemType { name }
        }
        errors
      }
    }`,
    { id: workItemGID, typeId: workItemTypeGID }
  );

  if (data.workItemConvert.errors?.length > 0) {
    throw new Error(`Conversion failed: ${data.workItemConvert.errors.join(", ")}`);
  }

  return {
    id: data.workItemConvert.workItem!.id,
    type: data.workItemConvert.workItem!.workItemType.name,
  };
}

// --- Work item hierarchy ---

/**
 * Remove the parent from a work item.
 */
async function removeIssueParent(projectId: string, issueIid: number): Promise<void> {
  const { workItemGID } = await resolveWorkItemGID(projectId, issueIid);

  const data = await executeGraphQL<{
    workItemUpdate: {
      workItem: { id: string } | null;
      errors: string[];
    };
  }>(
    `mutation($id: WorkItemID!) {
      workItemUpdate(input: { id: $id, hierarchyWidget: { parentId: null } }) {
        workItem { id }
        errors
      }
    }`,
    { id: workItemGID }
  );

  if (data.workItemUpdate.errors?.length > 0) {
    throw new Error(`Failed to remove parent: ${data.workItemUpdate.errors.join(", ")}`);
  }
}

// --- Work item status ---

/**
 * List available statuses for a work item type in a project.
 * Requires Premium/Ultimate with configurable statuses enabled.
 */
async function listIssueStatuses(projectId: string, workItemType: string = "issue"): Promise<any> {
  const projectPath = await resolveProjectPath(projectId);
  const typeName = WORK_ITEM_TYPE_NAMES[workItemType] || "Issue";

  const data = await executeWorkItemGraphQL<{
    namespace: {
      workItemTypes: {
        nodes: Array<{
          id: string;
          name: string;
          supportedConversionTypes: Array<{ id: string; name: string }>;
          widgetDefinitions: Array<any>;
        }>;
      };
    };
  }>(
    `query($path: ID!, $typeName: IssueType) {
      namespace(fullPath: $path) {
        workItemTypes(name: $typeName) {
          nodes {
            id
            name
            supportedConversionTypes { id name }
            widgetDefinitions {
              __typename
              ... on WorkItemWidgetDefinitionStatus {
                allowedStatuses {
                  id
                  name
                  iconName
                  color
                  position
                }
              }
              ... on WorkItemWidgetDefinitionHierarchy {
                allowedChildTypes { nodes { id name } }
                allowedParentTypes { nodes { id name } }
              }
            }
          }
        }
      }
    }`,
    { path: projectPath, typeName: typeName.replace(/ /g, "_").toUpperCase() }
  );

  const typeNodes = data.namespace?.workItemTypes?.nodes;
  if (!typeNodes || typeNodes.length === 0) {
    throw new ToolInputError(
      withRecoveryHint(
        `Work item type '${typeName}' not found in project`,
        WORK_ITEM_TYPE_NOT_FOUND_HINT
      )
    );
  }

  const typeNode = typeNodes[0];

  // Extract statuses from the status widget definition
  const statusWidget = typeNode.widgetDefinitions?.find(
    (w: any) => w.__typename === "WorkItemWidgetDefinitionStatus"
  );
  const statuses = statusWidget?.allowedStatuses || [];

  // Extract hierarchy info
  const hierarchyWidget = typeNode.widgetDefinitions?.find(
    (w: any) => w.__typename === "WorkItemWidgetDefinitionHierarchy"
  );

  const result: Record<string, any> = {
    work_item_type: typeNode.name,
    statuses_available: statuses.length > 0,
    statuses,
  };

  // Add supported conversion types
  const conversionTypes = typeNode.supportedConversionTypes || [];
  if (conversionTypes.length > 0) {
    result.supported_conversion_types = conversionTypes.map((t: any) => t.name);
  }

  // Add allowed child/parent types
  const childTypes = hierarchyWidget?.allowedChildTypes?.nodes || [];
  const parentTypes = hierarchyWidget?.allowedParentTypes?.nodes || [];
  if (childTypes.length > 0) {
    result.allowed_child_types = childTypes.map((t: any) => t.name);
  }
  if (parentTypes.length > 0) {
    result.allowed_parent_types = parentTypes.map((t: any) => t.name);
  }

  return result;
}

/**
 * List available custom field definitions for a work item type.
 */
async function listCustomFieldDefinitions(
  projectId: string,
  workItemType: string = "issue"
): Promise<any> {
  const projectPath = await resolveProjectPath(projectId);
  const typeName = WORK_ITEM_TYPE_NAMES[workItemType] || "Issue";

  const data = await executeWorkItemGraphQL<{
    namespace: {
      workItemTypes: {
        nodes: Array<{
          id: string;
          name: string;
          widgetDefinitions: Array<any>;
        }>;
      };
    };
  }>(
    `query($path: ID!, $typeName: IssueType) {
      namespace(fullPath: $path) {
        workItemTypes(name: $typeName) {
          nodes {
            id
            name
            widgetDefinitions {
              __typename
              ... on WorkItemWidgetDefinitionCustomFields {
                customFieldValues {
                  customField {
                    id
                    name
                    fieldType
                    selectOptions { id value }
                    workItemTypes { id name }
                  }
                }
              }
            }
          }
        }
      }
    }`,
    { path: projectPath, typeName: typeName.replace(/ /g, "_").toUpperCase() }
  );

  const typeNodes = data.namespace?.workItemTypes?.nodes;
  if (!typeNodes || typeNodes.length === 0) {
    throw new ToolInputError(
      withRecoveryHint(
        `Work item type '${typeName}' not found in project`,
        WORK_ITEM_TYPE_NOT_FOUND_HINT
      )
    );
  }

  const typeNode = typeNodes[0];
  const customFieldsWidget = typeNode.widgetDefinitions?.find(
    (w: any) => w.__typename === "WorkItemWidgetDefinitionCustomFields"
  );

  const fields = (customFieldsWidget?.customFieldValues || []).map((cfv: any) => {
    const cf = cfv.customField;
    const field: Record<string, any> = {
      id: cf?.id,
      name: cf?.name,
      type: cf?.fieldType,
    };
    const options = cf?.selectOptions || [];
    if (options.length > 0) field.selectOptions = options;
    const types = (cf?.workItemTypes || []).map((t: any) => t.name);
    if (types.length > 0) field.workItemTypes = types;
    return field;
  });

  return {
    work_item_type: typeNode.name,
    custom_fields: fields,
  };
}

/**
 * Move a work item to a different project.
 */
async function moveWorkItem(projectId: string, iid: number, targetProjectId: string): Promise<any> {
  const projectPath = await resolveProjectPath(projectId);
  const targetPath = await resolveProjectPath(targetProjectId);

  const data = await executeGraphQL<{
    issueMove: {
      issue: { id: string; iid: string; webUrl: string } | null;
      errors: string[];
    };
  }>(
    `mutation($projectPath: ID!, $iid: String!, $targetProjectPath: ID!) {
      issueMove(input: { projectPath: $projectPath, iid: $iid, targetProjectPath: $targetProjectPath }) {
        issue { id iid webUrl }
        errors
      }
    }`,
    { projectPath: projectPath, iid: String(iid), targetProjectPath: targetPath }
  );

  if (data.issueMove.errors?.length > 0) {
    throw new Error(`Failed to move work item: ${data.issueMove.errors.join(", ")}`);
  }

  return data.issueMove.issue;
}

/**
 * List notes/discussions on a work item.
 */
async function listWorkItemNotes(
  projectId: string,
  iid: number,
  options: { page_size?: number; after?: string; sort?: string } = {}
): Promise<any> {
  const projectPath = await resolveProjectPath(projectId);

  const data = await executeGraphQL<{ namespace: any }>(
    `query($path: ID!, $iid: String!, $pageSize: Int, $after: String, $sort: WorkItemDiscussionsSort) {
      namespace(fullPath: $path) {
        workItem(iid: $iid) {
          id
          widgets(onlyTypes: [NOTES]) {
            ... on WorkItemWidgetNotes {
              discussionLocked
              discussions(first: $pageSize, after: $after, filter: ALL_NOTES, sort: $sort) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  id
                  resolved
                  resolvable
                  notes {
                    nodes {
                      id
                      body
                      system
                      internal
                      createdAt
                      lastEditedAt
                      author { username }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }`,
    {
      path: projectPath,
      iid: String(iid),
      pageSize: options.page_size || 20,
      after: options.after || null,
      sort: options.sort || "CREATED_ASC",
    }
  );

  const workItem = data.namespace?.workItem;
  if (!workItem) {
    throw new ToolInputError(
      withRecoveryHint(
        `Work item #${iid} not found in project ${projectPath}`,
        WORK_ITEM_NOT_FOUND_HINT
      )
    );
  }

  const notesWidget = workItem.widgets?.find((w: any) => w.discussions);
  const discussions = notesWidget?.discussions;

  // Flatten to lean output
  const items = (discussions?.nodes || []).map((d: any) => {
    const notes = (d.notes?.nodes || []).map((n: any) => {
      const note: Record<string, any> = {
        id: n.id,
        author: n.author?.username,
        body: n.body,
        createdAt: n.createdAt,
      };
      if (n.system) note.system = true;
      if (n.internal) note.internal = true;
      if (n.lastEditedAt) note.lastEditedAt = n.lastEditedAt;
      return note;
    });
    const discussion: Record<string, any> = { id: d.id, notes };
    if (d.resolved) discussion.resolved = true;
    if (d.resolvable) discussion.resolvable = true;
    return discussion;
  });

  return {
    discussions: items,
    pageInfo: discussions?.pageInfo || {},
  };
}

/**
 * Create a note on a work item.
 */
async function createWorkItemNote(
  projectId: string,
  iid: number,
  body: string,
  options: { internal?: boolean; discussion_id?: string } = {}
): Promise<any> {
  const { workItemGID } = await resolveWorkItemGID(projectId, iid);

  const varDefs = ["$noteableId: NoteableID!", "$body: String!"];
  const inputParts = ["noteableId: $noteableId", "body: $body"];
  const variables: Record<string, any> = { noteableId: workItemGID, body };

  if (options.internal) {
    varDefs.push("$internal: Boolean");
    inputParts.push("internal: $internal");
    variables.internal = true;
  }

  if (options.discussion_id) {
    varDefs.push("$discussionId: DiscussionID");
    inputParts.push("discussionId: $discussionId");
    variables.discussionId = options.discussion_id;
  }

  const data = await executeGraphQL<{
    createNote: {
      note: { id: string; body: string; discussion: { id: string } } | null;
      errors: string[];
    };
  }>(
    `mutation(${varDefs.join(", ")}) {
      createNote(input: { ${inputParts.join(", ")} }) {
        note {
          id
          body
          discussion { id }
        }
        errors
      }
    }`,
    variables
  );

  if (data.createNote.errors?.length > 0) {
    throw new Error(`Failed to create note: ${data.createNote.errors.join(", ")}`);
  }

  return data.createNote.note;
}

// --- Incident Timeline Events ---

/**
 * List timeline events for an incident.
 */
async function getTimelineEvents(projectId: string, incidentIid: number): Promise<any> {
  const { workItemGID, projectPath } = await resolveWorkItemGID(projectId, incidentIid);
  // Timeline events expect gid://gitlab/Issue/... not gid://gitlab/WorkItem/...
  const incidentGID = workItemGID.replace("/WorkItem/", "/Issue/");

  const data = await executeGraphQL<{ project: any }>(
    `query($fullPath: ID!, $incidentId: IssueID!) {
      project(fullPath: $fullPath) {
        incidentManagementTimelineEvents(incidentId: $incidentId) {
          nodes {
            id
            note
            noteHtml
            action
            occurredAt
            createdAt
            timelineEventTags {
              nodes {
                id
                name
              }
            }
          }
        }
      }
    }`,
    { fullPath: projectPath, incidentId: incidentGID }
  );

  const events = data.project?.incidentManagementTimelineEvents?.nodes || [];

  return events.map((e: any) => {
    const event: Record<string, any> = {
      id: e.id,
      note: e.note,
      action: e.action,
      occurredAt: e.occurredAt,
      createdAt: e.createdAt,
    };
    if (e.noteHtml) event.noteHtml = e.noteHtml;
    const tags = (e.timelineEventTags?.nodes || []).map((t: any) => t.name);
    if (tags.length > 0) event.tags = tags;
    return event;
  });
}

/**
 * Create a timeline event on an incident.
 */
async function createTimelineEvent(
  projectId: string,
  incidentIid: number,
  note: string,
  occurredAt: string,
  tagNames?: string[]
): Promise<any> {
  const { workItemGID } = await resolveWorkItemGID(projectId, incidentIid);
  // Timeline events expect gid://gitlab/Issue/... not gid://gitlab/WorkItem/...
  const incidentGID = workItemGID.replace("/WorkItem/", "/Issue/");

  const variables: Record<string, any> = {
    input: {
      incidentId: incidentGID,
      note,
      occurredAt,
    },
  };
  if (tagNames && tagNames.length > 0) {
    variables.input.timelineEventTagNames = tagNames;
  }

  const data = await executeGraphQL<{
    timelineEventCreate: {
      timelineEvent: any;
      errors: string[];
    };
  }>(
    `mutation CreateTimelineEvent($input: TimelineEventCreateInput!) {
      timelineEventCreate(input: $input) {
        timelineEvent {
          id
          note
          noteHtml
          action
          occurredAt
          createdAt
          timelineEventTags {
            nodes {
              id
              name
            }
          }
        }
        errors
      }
    }`,
    variables
  );

  if (data.timelineEventCreate.errors?.length > 0) {
    throw new Error(
      `Failed to create timeline event: ${data.timelineEventCreate.errors.join(", ")}`
    );
  }

  const e = data.timelineEventCreate.timelineEvent;
  const result: Record<string, any> = {
    id: e.id,
    note: e.note,
    action: e.action,
    occurredAt: e.occurredAt,
    createdAt: e.createdAt,
  };
  if (e.noteHtml) result.noteHtml = e.noteHtml;
  const tags = (e.timelineEventTags?.nodes || []).map((t: any) => t.name);
  if (tags.length > 0) result.tags = tags;
  return result;
}

/**
 * Update the severity of an incident.
 * Accepts projectPath directly to avoid redundant REST calls when called from updateWorkItem.
 */
async function updateIncidentSeverity(
  projectPath: string,
  incidentIid: number,
  severity: string
): Promise<any> {
  const data = await executeGraphQL<{
    issueSetSeverity: {
      errors: string[];
      issue: { iid: string; id: string; severity: string } | null;
    };
  }>(
    `mutation($projectPath: ID!, $severity: IssuableSeverity!, $iid: String!) {
      issueSetSeverity(input: { iid: $iid, severity: $severity, projectPath: $projectPath }) {
        errors
        issue {
          iid
          id
          severity
        }
      }
    }`,
    { projectPath, severity, iid: String(incidentIid) }
  );

  if (data.issueSetSeverity.errors?.length > 0) {
    throw new Error(`Failed to set severity: ${data.issueSetSeverity.errors.join(", ")}`);
  }

  return data.issueSetSeverity.issue;
}

/**
 * Update the escalation status of an incident.
 * Accepts projectPath directly to avoid redundant REST calls when called from updateWorkItem.
 */
async function updateIncidentEscalationStatus(
  projectPath: string,
  incidentIid: number,
  status: string
): Promise<any> {
  const data = await executeGraphQL<{
    issueSetEscalationStatus: {
      errors: string[];
      issue: { id: string; escalationStatus: string } | null;
    };
  }>(
    `mutation($projectPath: ID!, $status: IssueEscalationStatus!, $iid: String!) {
      issueSetEscalationStatus(input: { projectPath: $projectPath, status: $status, iid: $iid }) {
        errors
        issue {
          id
          escalationStatus
        }
      }
    }`,
    { projectPath, status, iid: String(incidentIid) }
  );

  if (data.issueSetEscalationStatus.errors?.length > 0) {
    throw new Error(
      `Failed to set escalation status: ${data.issueSetEscalationStatus.errors.join(", ")}`
    );
  }

  return data.issueSetEscalationStatus.issue;
}

/**
 * Resolve a project ID/path or group ID/path to its full namespace path.
 * Use group:<id-or-path> or project:<id-or-path> to disambiguate numeric IDs.
 */
async function resolveProjectPath(projectId: string): Promise<string> {
  const { path } = await resolveProjectOrGroupPath(projectId);
  return path;
}

/**
 * Error handling for a /groups/ lookup made by resolveProjectOrGroupPath. GitLab answers a
 * missing group with "404 Group Not Found", which the body-based hint names as group_id. Only
 * group tools take group_id; namespace tools take project_id, so they get the project hint. A
 * namespace lookup that reaches this point has no iid to check, so the project hint is the one
 * that fits.
 */
function handleGroupLookupError(
  response: UndiciResponse,
  callerArg: "project_id" | "group_id"
): Promise<void> {
  return callerArg === "group_id"
    ? handleGitLabError(response)
    : handleGitLabErrorWithNotFoundHint(response, PROJECT_NOT_FOUND_HINT);
}

/**
 * Resolve a project or group path and identify which GraphQL root field to use.
 * Bare numeric IDs resolve as projects for backwards compatibility; use group:<id>
 * when the numeric value is a GitLab group ID.
 * callerArg names the argument the calling tool takes, so a missing group gets the hint for it.
 */
export async function resolveProjectOrGroupPath(
  projectId: string,
  callerArg: "project_id" | "group_id" = "project_id"
): Promise<{ path: string; kind: "project" | "group" }> {
  const decodedProjectId = decodeURIComponent(projectId);
  const namespaceMatch = decodedProjectId.match(/^(group|project):(.+)$/i);
  const explicitKind = namespaceMatch?.[1]?.toLowerCase() as "group" | "project" | undefined;
  const requestedProjectId = namespaceMatch ? namespaceMatch[2] : decodedProjectId;

  if (explicitKind === "group" && getEffectiveAllowedProjectIds().length > 0) {
    throw new Error(
      "group:<id-or-path> cannot be used while a project allowlist is in effect (GITLAB_ALLOWED_PROJECT_IDS or a session scope), because the project allowlist does not cover groups"
    );
  }

  const effectiveProjectId = getEffectiveProjectId(requestedProjectId);

  if (explicitKind === "group") {
    const groupUrl = new URL(
      `${getEffectiveApiUrl()}/groups/${encodeGitLabPathSegment(effectiveProjectId)}`
    );
    const groupResponse = await fetch(groupUrl.toString(), {
      ...getFetchConfig(),
    });
    await handleGroupLookupError(groupResponse, callerArg);
    const group: any = await groupResponse.json();
    return { path: group.full_path as string, kind: "group" };
  }

  const projectUrl = new URL(
    `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(effectiveProjectId)}`
  );
  const projectResponse = await fetch(projectUrl.toString(), {
    ...getFetchConfig(),
  });

  // On project 404, fall back to groups — but only for path-like identifiers.
  // Numeric IDs must not fall back: group and project IDs share no namespace,
  // so a numeric project 404 should fail immediately rather than silently
  // resolving to an unrelated group with the same integer ID.
  if (
    projectResponse.status === 404 &&
    !explicitKind &&
    getEffectiveAllowedProjectIds().length === 0 &&
    !/^\d+$/.test(effectiveProjectId)
  ) {
    const groupUrl = new URL(
      `${getEffectiveApiUrl()}/groups/${encodeGitLabPathSegment(effectiveProjectId)}`
    );
    const groupResponse = await fetch(groupUrl.toString(), {
      ...getFetchConfig(),
    });
    if (groupResponse.ok) {
      const group: any = await groupResponse.json();
      return { path: group.full_path as string, kind: "group" };
    }
    // Surface the group error
    await handleGroupLookupError(groupResponse, callerArg);
  }

  await handleGitLabError(projectResponse);
  const project: any = await projectResponse.json();
  return { path: project.path_with_namespace, kind: "project" };
}

/**
 * Get a single work item with all widget data.
 */
async function getWorkItem(projectId: string, iid: number): Promise<any> {
  const projectPath = await resolveProjectPath(projectId);

  const data = await executeWorkItemGraphQL<{
    namespace: { workItem: any };
  }>(
    `query($path: ID!, $iid: String!) {
      namespace(fullPath: $path) {
        workItem(iid: $iid) {
          id
          iid
          title
          state
          description
          webUrl
          confidential
          author { username }
          createdAt
          closedAt
          workItemType { name }
          widgets {
            __typename
            ... on WorkItemWidgetHierarchy {
              hasChildren hasParent
              parent { id iid title webUrl workItemType { name } namespace { fullPath } }
              children { nodes { id iid title state webUrl workItemType { name } namespace { fullPath } } }
            }
            ... on WorkItemWidgetStatus { status { id name category color iconName position } }
            ... on WorkItemWidgetCustomFields {
              customFieldValues {
                __typename
                customField { id name fieldType }
                ... on WorkItemNumberFieldValue { value }
                ... on WorkItemTextFieldValue { value }
                ... on WorkItemSelectFieldValue {
                  selectedOptions { id value }
                }
              }
            }
            ... on WorkItemWidgetLabels { labels { nodes { id title color } } }
            ... on WorkItemWidgetAssignees { assignees { nodes { id username name } } }
            ... on WorkItemWidgetWeight { weight rolledUpWeight rolledUpCompletedWeight }
            ... on WorkItemWidgetHealthStatus { healthStatus }
            ... on WorkItemWidgetStartAndDueDate { startDate dueDate }
            ... on WorkItemWidgetMilestone { milestone { id title } }
            ... on WorkItemWidgetLinkedItems {
              blocked blockedByCount blockingCount
              linkedItems { nodes { linkType workItem { id iid title state webUrl workItemType { name } namespace { fullPath } } } }
            }
            ... on WorkItemWidgetTimeTracking {
              timeEstimate totalTimeSpent
            }
            ... on WorkItemWidgetDevelopment {
              willAutoCloseByMergeRequest
              relatedBranches { nodes { name } }
              relatedMergeRequests {
                nodes { iid title webUrl state sourceBranch }
              }
              closingMergeRequests {
                nodes {
                  mergeRequest { iid title webUrl state sourceBranch }
                }
              }
              featureFlags { nodes { name active } }
            }
            ... on WorkItemWidgetIteration {
              iteration { id title startDate dueDate webUrl iterationCadence { id title } }
            }
            ... on WorkItemWidgetProgress { progress }
            ... on WorkItemWidgetColor { color textColor }
          }
        }
      }
    }`,
    { path: projectPath, iid: String(iid) }
  );

  if (!data.namespace?.workItem) {
    throw new ToolInputError(
      withRecoveryHint(
        `Work item #${iid} not found in project ${projectPath}`,
        WORK_ITEM_NOT_FOUND_HINT
      )
    );
  }

  const wi = data.namespace.workItem;
  const widgets = wi.widgets || [];

  // Flatten widget data into a clean response
  const hierarchyWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetHierarchy");
  const statusWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetStatus");
  const labelsWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetLabels");
  const assigneesWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetAssignees");
  const weightWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetWeight");
  const healthStatusWidget = widgets.find(
    (w: any) => w.__typename === "WorkItemWidgetHealthStatus"
  );
  const datesWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetStartAndDueDate");
  const milestoneWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetMilestone");
  const linkedItemsWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetLinkedItems");
  const timeTrackingWidget = widgets.find(
    (w: any) => w.__typename === "WorkItemWidgetTimeTracking"
  );
  const developmentWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetDevelopment");
  const customFieldsWidget = widgets.find(
    (w: any) => w.__typename === "WorkItemWidgetCustomFields"
  );

  // Build response, omitting null/empty values to keep output lean
  const result: Record<string, any> = {
    id: wi.id,
    iid: wi.iid,
    title: wi.title,
    state: wi.state,
    type: wi.workItemType?.name,
    webUrl: wi.webUrl,
  };

  if (wi.description) result.description = wi.description;
  if (wi.confidential) result.confidential = true;
  if (wi.author?.username) result.author = wi.author.username;
  if (wi.createdAt) result.createdAt = wi.createdAt;
  if (wi.closedAt) result.closedAt = wi.closedAt;
  if (statusWidget?.status)
    result.status = {
      name: statusWidget.status.name,
      id: statusWidget.status.id,
      category: statusWidget.status.category,
    };

  const labels = (labelsWidget?.labels?.nodes || []).map((l: any) => l.title);
  if (labels.length > 0) result.labels = labels;

  const assignees = (assigneesWidget?.assignees?.nodes || []).map((a: any) => a.username);
  if (assignees.length > 0) result.assignees = assignees;

  if (weightWidget?.weight != null) {
    result.weight = weightWidget.weight;
    if (weightWidget.rolledUpWeight != null) result.rolledUpWeight = weightWidget.rolledUpWeight;
    if (weightWidget.rolledUpCompletedWeight != null)
      result.rolledUpCompletedWeight = weightWidget.rolledUpCompletedWeight;
  }
  if (healthStatusWidget?.healthStatus) result.healthStatus = healthStatusWidget.healthStatus;
  if (datesWidget?.startDate) result.startDate = datesWidget.startDate;
  if (datesWidget?.dueDate) result.dueDate = datesWidget.dueDate;
  if (milestoneWidget?.milestone)
    result.milestone = { id: milestoneWidget.milestone.id, title: milestoneWidget.milestone.title };

  const iterationWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetIteration");
  if (iterationWidget?.iteration) {
    result.iteration = {
      id: iterationWidget.iteration.id,
      title: iterationWidget.iteration.title,
      startDate: iterationWidget.iteration.startDate,
      dueDate: iterationWidget.iteration.dueDate,
    };
  }

  const progressWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetProgress");
  if (progressWidget?.progress != null) result.progress = progressWidget.progress;

  const colorWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetColor");
  if (colorWidget?.color) result.color = colorWidget.color;

  if (hierarchyWidget?.parent)
    result.parent = {
      iid: hierarchyWidget.parent.iid,
      title: hierarchyWidget.parent.title,
      type: hierarchyWidget.parent.workItemType?.name,
      project: hierarchyWidget.parent.namespace?.fullPath,
      webUrl: hierarchyWidget.parent.webUrl,
    };
  const children = hierarchyWidget?.children?.nodes || [];
  if (children.length > 0)
    result.children = children.map((c: any) => ({
      iid: c.iid,
      title: c.title,
      state: c.state,
      type: c.workItemType?.name,
      project: c.namespace?.fullPath,
      webUrl: c.webUrl,
    }));

  if (linkedItemsWidget?.blocked) result.blocked = true;
  if (linkedItemsWidget?.blockedByCount > 0)
    result.blockedByCount = linkedItemsWidget.blockedByCount;
  if (linkedItemsWidget?.blockingCount > 0) result.blockingCount = linkedItemsWidget.blockingCount;
  const linkedNodes = linkedItemsWidget?.linkedItems?.nodes || [];
  if (linkedNodes.length > 0) {
    result.linkedItems = linkedNodes.map((n: any) => ({
      linkType: n.linkType,
      iid: n.workItem?.iid,
      title: n.workItem?.title,
      state: n.workItem?.state,
      type: n.workItem?.workItemType?.name,
      project: n.workItem?.namespace?.fullPath,
      webUrl: n.workItem?.webUrl,
    }));
  }

  if (timeTrackingWidget?.timeEstimate > 0) result.timeEstimate = timeTrackingWidget.timeEstimate;
  if (timeTrackingWidget?.totalTimeSpent > 0)
    result.totalTimeSpent = timeTrackingWidget.totalTimeSpent;

  // Development: only include if there's actual data
  const relatedMRs = developmentWidget?.relatedMergeRequests?.nodes || [];
  const closingMRs = (developmentWidget?.closingMergeRequests?.nodes || []).map(
    (n: any) => n.mergeRequest
  );
  const branches = developmentWidget?.relatedBranches?.nodes || [];
  const flags = developmentWidget?.featureFlags?.nodes || [];
  if (relatedMRs.length > 0 || closingMRs.length > 0 || branches.length > 0 || flags.length > 0) {
    const dev: Record<string, any> = {};
    if (relatedMRs.length > 0) dev.relatedMergeRequests = relatedMRs;
    if (closingMRs.length > 0) dev.closingMergeRequests = closingMRs;
    if (branches.length > 0) dev.relatedBranches = branches.map((b: any) => b.name);
    if (flags.length > 0) dev.featureFlags = flags;
    result.development = dev;
  }

  const cfValues = (customFieldsWidget?.customFieldValues || []).filter(
    (cfv: any) => cfv.value != null || cfv.selectedOptions != null
  );
  if (cfValues.length > 0) {
    result.customFields = cfValues.map((cfv: any) => ({
      name: cfv.customField?.name,
      type: cfv.customField?.fieldType,
      value: cfv.value ?? cfv.selectedOptions ?? null,
    }));
  }

  return result;
}

/**
 * List work items in a project or group namespace with filters.
 */
async function listWorkItems(
  projectId: string,
  options: {
    types?: string[];
    state?: string;
    search?: string;
    assignee_usernames?: string[];
    label_names?: string[];
    first?: number;
    after?: string;
  }
): Promise<any> {
  const namespace = await resolveProjectOrGroupPath(projectId);
  const rootField = namespace.kind === "group" ? "group" : "project";

  // Map type names to GraphQL enum values
  const typeMap: Record<string, string> = {
    issue: "ISSUE",
    task: "TASK",
    incident: "INCIDENT",
    test_case: "TEST_CASE",
    epic: "EPIC",
    key_result: "KEY_RESULT",
    objective: "OBJECTIVE",
    requirement: "REQUIREMENT",
    ticket: "TICKET",
  };

  const variables: Record<string, any> = {
    path: namespace.path,
    first: options.first || 20,
  };

  if (options.types && options.types.length > 0) {
    variables.types = options.types.map(t => typeMap[t] || t.replace(/ /g, "_").toUpperCase());
  }
  if (options.state) {
    variables.state = options.state === "opened" ? "opened" : "closed";
  }
  if (options.search) {
    variables.search = options.search;
  }
  if (options.assignee_usernames && options.assignee_usernames.length > 0) {
    variables.assigneeUsernames = options.assignee_usernames;
  }
  if (options.label_names && options.label_names.length > 0) {
    variables.labelName = options.label_names;
  }
  if (options.after) {
    variables.after = options.after;
  }

  const data = await executeWorkItemGraphQL<{ project?: any; group?: any }>(
    `query($path: ID!, $types: [IssueType!], $state: IssuableState, $search: String, $assigneeUsernames: [String!], $labelName: [String!], $first: Int, $after: String) {
      ${rootField}(fullPath: $path) {
        workItems(types: $types, state: $state, search: $search, assigneeUsernames: $assigneeUsernames, labelName: $labelName, first: $first, after: $after) {
          nodes {
            id iid title state webUrl workItemType { name }
            widgets {
              __typename
              ... on WorkItemWidgetStatus { status { id name category color } }
              ... on WorkItemWidgetLabels { labels { nodes { title } } }
              ... on WorkItemWidgetAssignees { assignees { nodes { username } } }
              ... on WorkItemWidgetWeight { weight }
              ... on WorkItemWidgetHealthStatus { healthStatus }
              ... on WorkItemWidgetStartAndDueDate { startDate dueDate }
              ... on WorkItemWidgetMilestone { milestone { id title } }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }`,
    variables
  );

  const workItemsRoot = namespace.kind === "group" ? data.group : data.project;
  const workItems = workItemsRoot?.workItems?.nodes || [];
  const pageInfo = workItemsRoot?.workItems?.pageInfo || {};

  // Flatten widget data for each item
  const items = workItems.map((wi: any) => {
    const widgets = wi.widgets || [];
    const statusWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetStatus");
    const labelsWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetLabels");
    const assigneesWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetAssignees");
    const weightWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetWeight");
    const healthStatusWidget = widgets.find(
      (w: any) => w.__typename === "WorkItemWidgetHealthStatus"
    );
    const datesWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetStartAndDueDate");
    const milestoneWidget = widgets.find((w: any) => w.__typename === "WorkItemWidgetMilestone");
    const item: Record<string, any> = {
      iid: wi.iid,
      title: wi.title,
      state: wi.state,
      type: wi.workItemType?.name,
      webUrl: wi.webUrl,
    };
    if (statusWidget?.status) item.status = statusWidget.status.name;
    const labels = (labelsWidget?.labels?.nodes || []).map((l: any) => l.title);
    if (labels.length > 0) item.labels = labels;
    const assignees = (assigneesWidget?.assignees?.nodes || []).map((a: any) => a.username);
    if (assignees.length > 0) item.assignees = assignees;
    if (weightWidget?.weight != null) item.weight = weightWidget.weight;
    if (healthStatusWidget?.healthStatus) item.healthStatus = healthStatusWidget.healthStatus;
    if (datesWidget?.startDate) item.startDate = datesWidget.startDate;
    if (datesWidget?.dueDate) item.dueDate = datesWidget.dueDate;
    if (milestoneWidget?.milestone) item.milestone = milestoneWidget.milestone.title;
    return item;
  });

  return { items, pageInfo };
}

/**
 * Create a new work item using GraphQL.
 */
async function createWorkItem(
  projectId: string,
  options: {
    title: string;
    type?: string;
    description?: string;
    labels?: string[];
    assignee_usernames?: string[];
    parent_iid?: number;
    weight?: number;
    health_status?: string;
    start_date?: string;
    due_date?: string;
    milestone_id?: string;
    iteration_id?: string;
    confidential?: boolean;
  }
): Promise<any> {
  const { path: projectPath, kind: namespaceKind } = await resolveProjectOrGroupPath(projectId);
  const typeName = options.type || "issue";
  const typeGID = await resolveWorkItemTypeGID(projectPath, typeName);

  // Build the input dynamically - only include widgets that have values
  const inputFields: string[] = [
    "$projectPath: ID!",
    "$title: String!",
    "$typeId: WorkItemsTypeID!",
  ];
  const inputValues: string[] = [
    "namespacePath: $projectPath",
    "title: $title",
    "workItemTypeId: $typeId",
  ];
  const variables: Record<string, any> = {
    projectPath,
    title: options.title,
    typeId: typeGID,
  };

  if (options.description !== undefined) {
    inputFields.push("$description: String!");
    inputValues.push("descriptionWidget: { description: $description }");
    variables.description = options.description;
  }

  // Resolve label names and usernames to GIDs in a single GraphQL call
  const { labelIds, userIds } = await resolveNamesToIds(
    projectPath,
    namespaceKind,
    options.labels,
    options.assignee_usernames
  );

  if (labelIds.length > 0) {
    inputFields.push("$labelIds: [LabelID!]!");
    inputValues.push("labelsWidget: { labelIds: $labelIds }");
    variables.labelIds = labelIds;
  }

  // Incidents don't support the weight widget
  if (options.weight !== undefined && typeName !== "incident") {
    inputFields.push("$weight: Int");
    inputValues.push("weightWidget: { weight: $weight }");
    variables.weight = options.weight;
  }

  // Resolve parent GID if provided
  if (options.parent_iid !== undefined) {
    const { workItemGID: parentGID } = await resolveWorkItemGID(projectId, options.parent_iid);
    inputFields.push("$parentId: WorkItemID");
    inputValues.push("hierarchyWidget: { parentId: $parentId }");
    variables.parentId = parentGID;
  }

  if (userIds.length > 0) {
    inputFields.push("$assigneeIds: [UserID!]!");
    inputValues.push("assigneesWidget: { assigneeIds: $assigneeIds }");
    variables.assigneeIds = userIds;
  }

  if (options.health_status !== undefined) {
    inputFields.push("$healthStatus: HealthStatus");
    inputValues.push("healthStatusWidget: { healthStatus: $healthStatus }");
    variables.healthStatus = options.health_status;
  }

  // Start and due date widget - combine into one widget
  if (options.start_date !== undefined || options.due_date !== undefined) {
    const dateParts: string[] = [];
    if (options.start_date !== undefined) {
      inputFields.push("$startDate: Date");
      dateParts.push("startDate: $startDate");
      variables.startDate = options.start_date;
    }
    if (options.due_date !== undefined) {
      inputFields.push("$dueDate: Date");
      dateParts.push("dueDate: $dueDate");
      variables.dueDate = options.due_date;
    }
    inputValues.push(`startAndDueDateWidget: { ${dateParts.join(", ")} }`);
  }

  if (options.milestone_id !== undefined) {
    // Convert numeric ID to GID format if needed
    const milestoneGID = options.milestone_id.startsWith("gid://")
      ? options.milestone_id
      : `gid://gitlab/Milestone/${options.milestone_id}`;
    inputFields.push("$milestoneId: MilestoneID");
    inputValues.push("milestoneWidget: { milestoneId: $milestoneId }");
    variables.milestoneId = milestoneGID;
  }

  if (options.iteration_id !== undefined) {
    const iterationGID = options.iteration_id.startsWith("gid://")
      ? options.iteration_id
      : `gid://gitlab/Iteration/${options.iteration_id}`;
    inputFields.push("$iterationId: IterationID");
    inputValues.push("iterationWidget: { iterationId: $iterationId }");
    variables.iterationId = iterationGID;
  }

  if (options.confidential !== undefined) {
    inputFields.push("$confidential: Boolean");
    inputValues.push("confidential: $confidential");
    variables.confidential = options.confidential;
  }

  const mutation = `mutation(${inputFields.join(", ")}) {
    workItemCreate(input: { ${inputValues.join(", ")} }) {
      workItem {
        id
        iid
        title
        webUrl
        workItemType { name }
      }
      errors
    }
  }`;

  const data = await executeGraphQL<{
    workItemCreate: {
      workItem: any;
      errors: string[];
    };
  }>(mutation, variables);

  if (data.workItemCreate.errors?.length > 0) {
    throw new Error(`Failed to create work item: ${data.workItemCreate.errors.join(", ")}`);
  }

  const wi = data.workItemCreate.workItem;
  return {
    id: wi.id,
    iid: wi.iid,
    title: wi.title,
    type: wi.workItemType?.name,
    webUrl: wi.webUrl,
  };
}

/**
 * Update a work item - consolidated handler for title, description, labels, assignees,
 * weight, state, status, parent, and children operations.
 */
async function updateWorkItem(
  projectId: string,
  iid: number,
  options: {
    title?: string;
    description?: string;
    add_labels?: string[];
    remove_labels?: string[];
    assignee_usernames?: string[];
    state_event?: string;
    weight?: number;
    status?: string;
    parent_iid?: number;
    parent_project_id?: string;
    remove_parent?: boolean;
    children_to_add?: Array<{ project_id?: string; iid: number }>;
    children_to_remove?: Array<{ project_id?: string; iid: number }>;
    health_status?: string;
    start_date?: string;
    due_date?: string;
    milestone_id?: string;
    iteration_id?: string;
    remove_iteration?: boolean;
    confidential?: boolean;
    linked_items_to_add?: Array<{ project_id?: string; iid: number; link_type?: string }>;
    linked_items_to_remove?: Array<{ project_id?: string; iid: number }>;
    custom_fields?: Array<{
      custom_field_id: string;
      text_value?: string;
      number_value?: number;
      selected_option_ids?: string[];
      date_value?: string;
    }>;
    severity?: string;
    escalation_status?: string;
  }
): Promise<any> {
  const { workItemGID, projectPath, namespaceKind } = await resolveWorkItemGID(projectId, iid);

  // Build the main workItemUpdate mutation dynamically
  const inputParts: string[] = ["id: $id"];
  const varDefs: string[] = ["$id: WorkItemID!"];
  const variables: Record<string, any> = { id: workItemGID };

  if (options.title !== undefined) {
    varDefs.push("$title: String");
    inputParts.push("title: $title");
    variables.title = options.title;
  }

  if (options.description !== undefined) {
    varDefs.push("$description: String!");
    inputParts.push("descriptionWidget: { description: $description }");
    variables.description = options.description;
  }

  // Resolve label names and usernames to GIDs in a single GraphQL call
  const allLabelNames = [...(options.add_labels || []), ...(options.remove_labels || [])];
  const needsResolve = allLabelNames.length > 0 || options.assignee_usernames?.length;
  const { labelIds: resolvedLabelIds, userIds } = needsResolve
    ? await resolveNamesToIds(
        projectPath,
        namespaceKind,
        allLabelNames.length > 0 ? allLabelNames : undefined,
        options.assignee_usernames
      )
    : { labelIds: [] as string[], userIds: [] as string[] };

  if (options.add_labels || options.remove_labels) {
    const labelParts: string[] = [];
    let offset = 0;

    if (options.add_labels && options.add_labels.length > 0) {
      const addIds = resolvedLabelIds.slice(0, options.add_labels.length);
      offset = options.add_labels.length;
      varDefs.push("$addLabelIds: [LabelID!]");
      labelParts.push("addLabelIds: $addLabelIds");
      variables.addLabelIds = addIds;
    }
    if (options.remove_labels && options.remove_labels.length > 0) {
      const removeIds = resolvedLabelIds.slice(offset);
      varDefs.push("$removeLabelIds: [LabelID!]");
      labelParts.push("removeLabelIds: $removeLabelIds");
      variables.removeLabelIds = removeIds;
    }

    if (labelParts.length > 0) {
      inputParts.push(`labelsWidget: { ${labelParts.join(", ")} }`);
    }
  }

  if (userIds.length > 0) {
    varDefs.push("$assigneeIds: [UserID!]!");
    inputParts.push("assigneesWidget: { assigneeIds: $assigneeIds }");
    variables.assigneeIds = userIds;
  }

  if (options.state_event !== undefined) {
    varDefs.push("$stateEvent: WorkItemStateEvent");
    inputParts.push("stateEvent: $stateEvent");
    variables.stateEvent = options.state_event === "close" ? "CLOSE" : "REOPEN";
  }

  if (options.weight !== undefined) {
    varDefs.push("$weight: Int");
    inputParts.push("weightWidget: { weight: $weight }");
    variables.weight = options.weight;
  }

  if (options.status !== undefined) {
    varDefs.push("$status: WorkItemsStatusesStatusID");
    inputParts.push("statusWidget: { status: $status }");
    variables.status = options.status;
  }

  if (options.health_status !== undefined) {
    varDefs.push("$healthStatus: HealthStatus");
    inputParts.push("healthStatusWidget: { healthStatus: $healthStatus }");
    variables.healthStatus = options.health_status;
  }

  // Start and due date widget - combine into one widget
  if (options.start_date !== undefined || options.due_date !== undefined) {
    const dateParts: string[] = [];
    if (options.start_date !== undefined) {
      varDefs.push("$startDate: Date");
      dateParts.push("startDate: $startDate");
      variables.startDate = options.start_date;
    }
    if (options.due_date !== undefined) {
      varDefs.push("$dueDate: Date");
      dateParts.push("dueDate: $dueDate");
      variables.dueDate = options.due_date;
    }
    inputParts.push(`startAndDueDateWidget: { ${dateParts.join(", ")} }`);
  }

  if (options.milestone_id !== undefined) {
    // Convert numeric ID to GID format if needed
    const milestoneGID = options.milestone_id.startsWith("gid://")
      ? options.milestone_id
      : `gid://gitlab/Milestone/${options.milestone_id}`;
    varDefs.push("$milestoneId: MilestoneID");
    inputParts.push("milestoneWidget: { milestoneId: $milestoneId }");
    variables.milestoneId = milestoneGID;
  }

  if (options.remove_iteration) {
    inputParts.push("iterationWidget: { iterationId: null }");
  } else if (options.iteration_id !== undefined) {
    const iterationGID = options.iteration_id.startsWith("gid://")
      ? options.iteration_id
      : `gid://gitlab/Iteration/${options.iteration_id}`;
    varDefs.push("$iterationId: IterationID");
    inputParts.push("iterationWidget: { iterationId: $iterationId }");
    variables.iterationId = iterationGID;
  }

  if (options.confidential !== undefined) {
    varDefs.push("$confidential: Boolean");
    inputParts.push("confidential: $confidential");
    variables.confidential = options.confidential;
  }

  // Custom fields widget
  if (options.custom_fields && options.custom_fields.length > 0) {
    const cfValues = options.custom_fields.map(cf => {
      const cfId = cf.custom_field_id.startsWith("gid://")
        ? cf.custom_field_id
        : `gid://gitlab/IssuablesCustomField/${cf.custom_field_id}`;
      const val: any = { customFieldId: cfId };
      if (cf.text_value !== undefined) val.textValue = cf.text_value;
      if (cf.number_value !== undefined) val.numberValue = cf.number_value;
      if (cf.selected_option_ids !== undefined) val.selectedOptionIds = cf.selected_option_ids;
      if (cf.date_value !== undefined) val.dateValue = cf.date_value;
      return val;
    });
    varDefs.push("$customFieldsWidget: [WorkItemWidgetCustomFieldValueInputType!]");
    inputParts.push("customFieldsWidget: $customFieldsWidget");
    variables.customFieldsWidget = cfValues;
  }

  // Hierarchy: set parent or remove parent
  if (options.remove_parent) {
    inputParts.push("hierarchyWidget: { parentId: null }");
  } else if (options.parent_iid !== undefined) {
    const parentProjectId = options.parent_project_id || projectId;
    const { workItemGID: parentGID } = await resolveWorkItemGID(
      parentProjectId,
      options.parent_iid
    );
    varDefs.push("$parentId: WorkItemID");
    inputParts.push("hierarchyWidget: { parentId: $parentId }");
    variables.parentId = parentGID;
  }

  // Execute the main update mutation
  const mutation = `mutation(${varDefs.join(", ")}) {
    workItemUpdate(input: { ${inputParts.join(", ")} }) {
      workItem {
        id
        iid
        title
        state
        webUrl
        workItemType { name }
        widgets {
          __typename
          ... on WorkItemWidgetStatus { status { id name category color } }
          ... on WorkItemWidgetLabels { labels { nodes { title } } }
          ... on WorkItemWidgetAssignees { assignees { nodes { username } } }
          ... on WorkItemWidgetWeight { weight }
          ... on WorkItemWidgetHierarchy {
            parent { id title workItemType { name } }
          }
          ... on WorkItemWidgetHealthStatus { healthStatus }
          ... on WorkItemWidgetStartAndDueDate { startDate dueDate }
          ... on WorkItemWidgetMilestone { milestone { id title } }
          ... on WorkItemWidgetIteration { iteration { id iid title } }
        }
      }
      errors
    }
  }`;

  const data = await executeWorkItemGraphQL<{
    workItemUpdate: { workItem: any; errors: string[] };
  }>(mutation, variables);

  if (data.workItemUpdate.errors?.length > 0) {
    throw new Error(`Failed to update work item: ${data.workItemUpdate.errors.join(", ")}`);
  }

  // Handle children_to_add: use separate workItemUpdate call with hierarchyWidget.childrenIds
  if (options.children_to_add && options.children_to_add.length > 0) {
    const childGIDs: string[] = [];
    for (const child of options.children_to_add) {
      const { workItemGID: childGID } = await resolveWorkItemGID(
        child.project_id || projectId,
        child.iid
      );
      childGIDs.push(childGID);
    }
    const addData = await executeGraphQL<{
      workItemUpdate: { errors: string[] };
    }>(
      `mutation($id: WorkItemID!, $childrenIds: [WorkItemID!]!) {
        workItemUpdate(input: { id: $id, hierarchyWidget: { childrenIds: $childrenIds } }) {
          errors
        }
      }`,
      { id: workItemGID, childrenIds: childGIDs }
    );
    if (addData.workItemUpdate.errors?.length > 0) {
      throw new Error(`Failed to add children: ${addData.workItemUpdate.errors.join(", ")}`);
    }
  }

  // Handle children_to_remove: remove parent from each child
  if (options.children_to_remove && options.children_to_remove.length > 0) {
    for (const child of options.children_to_remove) {
      await removeIssueParent(child.project_id || projectId, child.iid);
    }
  }

  // Handle linked_items_to_add: use workItemAddLinkedItems mutation
  if (options.linked_items_to_add && options.linked_items_to_add.length > 0) {
    // Group by link_type since each mutation call needs a single linkType
    const groupedByType: Record<string, string[]> = {};
    for (const item of options.linked_items_to_add) {
      const linkType = item.link_type || "RELATED";
      if (!groupedByType[linkType]) groupedByType[linkType] = [];
      const { workItemGID: targetGID } = await resolveWorkItemGID(
        item.project_id || projectId,
        item.iid
      );
      groupedByType[linkType].push(targetGID);
    }
    for (const [linkType, targetGIDs] of Object.entries(groupedByType)) {
      const addLinkedData = await executeGraphQL<{
        workItemAddLinkedItems: { errors: string[] };
      }>(
        `mutation($id: WorkItemID!, $workItemsIds: [WorkItemID!]!, $linkType: WorkItemRelatedLinkType!) {
          workItemAddLinkedItems(input: { id: $id, workItemsIds: $workItemsIds, linkType: $linkType }) {
            errors
          }
        }`,
        { id: workItemGID, workItemsIds: targetGIDs, linkType }
      );
      if (addLinkedData.workItemAddLinkedItems.errors?.length > 0) {
        throw new Error(
          `Failed to add linked items: ${addLinkedData.workItemAddLinkedItems.errors.join(", ")}`
        );
      }
    }
  }

  // Handle linked_items_to_remove: use workItemRemoveLinkedItems mutation
  if (options.linked_items_to_remove && options.linked_items_to_remove.length > 0) {
    const targetGIDs: string[] = [];
    for (const item of options.linked_items_to_remove) {
      const { workItemGID: targetGID } = await resolveWorkItemGID(
        item.project_id || projectId,
        item.iid
      );
      targetGIDs.push(targetGID);
    }
    const removeLinkedData = await executeGraphQL<{
      workItemRemoveLinkedItems: { errors: string[] };
    }>(
      `mutation($id: WorkItemID!, $workItemsIds: [WorkItemID!]!) {
        workItemRemoveLinkedItems(input: { id: $id, workItemsIds: $workItemsIds }) {
          errors
        }
      }`,
      { id: workItemGID, workItemsIds: targetGIDs }
    );
    if (removeLinkedData.workItemRemoveLinkedItems.errors?.length > 0) {
      throw new Error(
        `Failed to remove linked items: ${removeLinkedData.workItemRemoveLinkedItems.errors.join(", ")}`
      );
    }
  }

  // Handle incident-specific fields via separate mutations
  if (options.severity !== undefined) {
    await updateIncidentSeverity(projectPath, iid, options.severity);
  }
  if (options.escalation_status !== undefined) {
    await updateIncidentEscalationStatus(projectPath, iid, options.escalation_status);
  }

  // Flatten the response
  const wi = data.workItemUpdate.workItem;
  const widgets = wi?.widgets || [];
  const statusW = widgets.find((w: any) => w.__typename === "WorkItemWidgetStatus");
  const labelsW = widgets.find((w: any) => w.__typename === "WorkItemWidgetLabels");
  const assigneesW = widgets.find((w: any) => w.__typename === "WorkItemWidgetAssignees");
  const weightW = widgets.find((w: any) => w.__typename === "WorkItemWidgetWeight");
  const hierarchyW = widgets.find((w: any) => w.__typename === "WorkItemWidgetHierarchy");
  const healthStatusW = widgets.find((w: any) => w.__typename === "WorkItemWidgetHealthStatus");
  const datesW = widgets.find((w: any) => w.__typename === "WorkItemWidgetStartAndDueDate");
  const milestoneW = widgets.find((w: any) => w.__typename === "WorkItemWidgetMilestone");
  const iterationW = widgets.find((w: any) => w.__typename === "WorkItemWidgetIteration");

  return {
    id: wi.id,
    iid: wi.iid,
    title: wi.title,
    state: wi.state,
    type: wi.workItemType?.name,
    webUrl: wi.webUrl,
    status: statusW?.status || null,
    labels: (labelsW?.labels?.nodes || []).map((l: any) => l.title),
    assignees: (assigneesW?.assignees?.nodes || []).map((a: any) => a.username),
    weight: weightW?.weight ?? null,
    parent: hierarchyW?.parent || null,
    healthStatus: healthStatusW?.healthStatus || null,
    startDate: datesW?.startDate || null,
    dueDate: datesW?.dueDate || null,
    milestone: milestoneW?.milestone || null,
    iteration: iterationW?.iteration || null,
    children_added: options.children_to_add?.length || 0,
    children_removed: options.children_to_remove?.length || 0,
    linked_items_added: options.linked_items_to_add?.length || 0,
    linked_items_removed: options.linked_items_to_remove?.length || 0,
    ...(options.severity !== undefined && { severity: options.severity }),
    ...(options.escalation_status !== undefined && {
      escalation_status: options.escalation_status,
    }),
  };
}

export async function handleWorkItemToolCall(
  params: WorkItemToolCallParams
): Promise<WorkItemToolResult> {
  switch (params.name) {
    case "get_work_item": {
      const args = GetWorkItemSchema.parse(params.arguments);
      const result = await getWorkItem(args.project_id, args.iid);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "list_work_items": {
      const args = ListWorkItemsSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const result = await listWorkItems(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "create_work_item": {
      const args = CreateWorkItemSchema.parse(params.arguments);
      const { project_id, ...options } = args;
      const result = await createWorkItem(project_id, options);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "update_work_item": {
      const args = UpdateWorkItemSchema.parse(params.arguments);
      const { project_id, iid, ...options } = args;
      const result = await updateWorkItem(project_id, iid, options);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "convert_work_item_type": {
      const args = ConvertWorkItemTypeSchema.parse(params.arguments);
      const result = await convertIssueType(args.project_id, args.iid, args.new_type);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "list_work_item_statuses": {
      const args = ListWorkItemStatusesSchema.parse(params.arguments);
      const result = await listIssueStatuses(args.project_id, args.work_item_type);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "list_custom_field_definitions": {
      const args = ListCustomFieldDefinitionsSchema.parse(params.arguments);
      const result = await listCustomFieldDefinitions(args.project_id, args.work_item_type);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "move_work_item": {
      const args = MoveWorkItemSchema.parse(params.arguments);
      const result = await moveWorkItem(args.project_id, args.iid, args.target_project_id);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "list_work_item_notes": {
      const args = ListWorkItemNotesSchema.parse(params.arguments);
      const result = await listWorkItemNotes(args.project_id, args.iid, args);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "create_work_item_note": {
      const args = CreateWorkItemNoteSchema.parse(params.arguments);
      const result = await createWorkItemNote(args.project_id, args.iid, args.body, args);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "get_timeline_events": {
      const args = GetTimelineEventsSchema.parse(params.arguments);
      const result = await getTimelineEvents(args.project_id, args.incident_iid);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    case "create_timeline_event": {
      const args = CreateTimelineEventSchema.parse(params.arguments);
      const result = await createTimelineEvent(
        args.project_id,
        args.incident_iid,
        args.note,
        args.occurred_at,
        args.tag_names
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
