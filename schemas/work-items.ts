import { z } from "zod";
import {
  coerceBooleanString,
  coerceBooleanStringDefault,
  coerceStringArray,
  flexibleBooleanOptional,
} from "./coerce.js";

// --- Work item schemas (GraphQL-based) ---

// Case-insensitive work item type enum (accepts "ISSUE", "Issue", "issue")
// Case-insensitive enum: lowercase the input, then validate against allowed values.
// (z.preprocess form so the enum stays visible to JSON Schema conversion;
// a transform().pipe() chain only exposes its input side as a plain string.)
const workItemTypeEnum = z.preprocess(
  v => (typeof v === "string" ? v.toLowerCase() : v),
  z.enum([
    "issue",
    "task",
    "incident",
    "test_case",
    "epic",
    "key_result",
    "objective",
    "requirement",
    "ticket",
  ])
);

const NamespaceIdOrPathSchema = z.coerce
  .string()
  .describe(
    "Project ID, URL-encoded project path, group path, or explicit namespace prefix for ambiguous numeric IDs (e.g. 'group/subgroup', 'group:123', or 'project:123')"
  );

// Common params for work item tools
const WorkItemParamsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID (IID) of the work item"),
});

export const GetWorkItemSchema = WorkItemParamsSchema;

export const ListWorkItemsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  types: z
    .array(workItemTypeEnum)
    .optional()
    .describe("Filter by work item types. If not set, returns all types."),
  state: z.enum(["opened", "closed"]).optional().describe("Filter by state"),
  search: z.string().optional().describe("Search in title and description"),
  assignee_usernames: z.array(z.string()).optional().describe("Filter by assignee usernames"),
  label_names: z.array(z.string()).optional().describe("Filter by label names"),
  first: z.coerce
    .number()
    .optional()
    .default(20)
    .describe("Number of items to return (max 100). Default 20."),
  after: z
    .string()
    .optional()
    .describe("Cursor for pagination (from previous response's endCursor)"),
});

export const CreateWorkItemSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  title: z.string().describe("Title of the work item"),
  type: workItemTypeEnum
    .optional()
    .default("issue")
    .describe("Type of work item to create. Defaults to 'issue'."),
  description: z.string().optional().describe("Description of the work item (Markdown supported)"),
  labels: coerceStringArray.optional().describe("Array of label names to assign"),
  assignee_usernames: coerceStringArray.optional().describe("Array of usernames to assign"),
  parent_iid: z.coerce.number().optional().describe("IID of the parent work item to set hierarchy"),
  weight: z.coerce.number().optional().describe("Weight of the work item"),
  health_status: z
    .enum(["onTrack", "needsAttention", "atRisk"])
    .optional()
    .describe("Set health status"),
  start_date: z.string().optional().describe("Start date in YYYY-MM-DD format"),
  due_date: z.string().optional().describe("Due date in YYYY-MM-DD format"),
  milestone_id: z
    .string()
    .optional()
    .describe(
      "Milestone ID (GitLab global ID format, e.g. 'gid://gitlab/Milestone/123', or numeric ID)"
    ),
  iteration_id: z
    .string()
    .optional()
    .describe(
      "Iteration ID (e.g. 'gid://gitlab/Iteration/123' or numeric ID). Use list_group_iterations to find available iterations."
    ),
  confidential: coerceBooleanString.optional().describe("Set confidentiality"),
});

export const UpdateWorkItemSchema = WorkItemParamsSchema.extend({
  title: z.string().optional().describe("New title"),
  description: z.string().optional().describe("New description (Markdown supported)"),
  add_labels: coerceStringArray.optional().describe("Label names to add"),
  remove_labels: coerceStringArray.optional().describe("Label names to remove"),
  assignee_usernames: coerceStringArray
    .optional()
    .describe("Set assignees by username (replaces existing)"),
  state_event: z.enum(["close", "reopen"]).optional().describe("Close or reopen the work item"),
  weight: z.coerce.number().optional().describe("Set weight (issues, tasks, epics only)"),
  status: z
    .string()
    .optional()
    .describe("Set status by ID. Use list_work_item_statuses to get available status IDs."),
  parent_iid: z.coerce
    .number()
    .optional()
    .describe(
      "Set parent work item by IID. Use with parent_project_id if parent is in a different project."
    ),
  parent_project_id: z.coerce
    .string()
    .optional()
    .describe(
      "Project ID or path of the parent work item (defaults to same project as the work item)"
    ),
  remove_parent: coerceBooleanString
    .optional()
    .describe("Set to true to remove the parent from hierarchy"),
  children_to_add: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the child work item. Defaults to the parent work item's project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the child work item"),
      })
    )
    .optional()
    .describe("Array of children to add to this work item's hierarchy"),
  children_to_remove: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the child work item. Defaults to the parent work item's project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the child work item"),
      })
    )
    .optional()
    .describe("Array of children to remove from this work item's hierarchy"),
  health_status: z
    .enum(["onTrack", "needsAttention", "atRisk"])
    .optional()
    .describe("Set health status on issues and epics"),
  start_date: z.string().optional().describe("Start date in YYYY-MM-DD format"),
  due_date: z.string().optional().describe("Due date in YYYY-MM-DD format"),
  milestone_id: z
    .string()
    .optional()
    .describe(
      "Milestone ID (GitLab global ID format, e.g. 'gid://gitlab/Milestone/123', or numeric ID)"
    ),
  iteration_id: z
    .string()
    .optional()
    .describe(
      "Iteration ID (e.g. 'gid://gitlab/Iteration/123' or numeric ID). Use list_group_iterations to find available iterations."
    ),
  remove_iteration: flexibleBooleanOptional.describe(
    "Set to true to remove the work item's iteration association. Mutually exclusive with iteration_id."
  ),
  confidential: coerceBooleanString.optional().describe("Set confidentiality"),
  linked_items_to_add: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the work item to link. Defaults to the same project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the work item to link"),
        link_type: z
          .enum(["RELATED", "BLOCKED_BY", "BLOCKS"])
          .optional()
          .default("RELATED")
          .describe("Link type: RELATED, BLOCKED_BY, or BLOCKS. Defaults to RELATED."),
      })
    )
    .optional()
    .describe("Work items to link"),
  linked_items_to_remove: z
    .array(
      z.object({
        project_id: z.coerce
          .string()
          .optional()
          .describe(
            "Project ID or path of the linked work item to remove. Defaults to the same project if omitted."
          ),
        iid: z.coerce.number().describe("IID of the linked work item to remove"),
      })
    )
    .optional()
    .describe("Linked work items to remove"),
  custom_fields: z
    .array(
      z.object({
        custom_field_id: z
          .string()
          .describe("Custom field ID (e.g. 'gid://gitlab/IssuablesCustomField/123' or numeric ID)"),
        text_value: z.string().optional().describe("Text value (for text fields)"),
        number_value: z.coerce.number().optional().describe("Number value (for number fields)"),
        selected_option_ids: z
          .array(z.string())
          .optional()
          .describe("Selected option IDs (for select fields)"),
        date_value: z
          .string()
          .optional()
          .describe("Date value in YYYY-MM-DD format (for date fields)"),
      })
    )
    .optional()
    .describe("Custom field values to set"),
  severity: z
    .enum(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"])
    .optional()
    .describe("Incident only: set severity level"),
  escalation_status: z
    .enum(["TRIGGERED", "ACKNOWLEDGED", "RESOLVED", "IGNORED"])
    .optional()
    .describe("Incident only: set escalation status"),
}).refine(args => !(args.remove_iteration && args.iteration_id !== undefined), {
  message: "Provide either iteration_id or remove_iteration, not both",
});

export const ConvertWorkItemTypeSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  new_type: workItemTypeEnum.describe("The target work item type to convert to"),
});

export const ListWorkItemStatusesSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  work_item_type: workItemTypeEnum
    .optional()
    .default("issue")
    .describe("The work item type to list available statuses for. Defaults to 'issue'."),
});

export const ListWorkItemNotesSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  page_size: z.coerce
    .number()
    .optional()
    .default(20)
    .describe("Number of discussions to return (default 20)"),
  after: z.string().optional().describe("Cursor for pagination"),
  sort: z
    .enum(["CREATED_ASC", "CREATED_DESC"])
    .optional()
    .default("CREATED_ASC")
    .describe("Sort order for discussions"),
});

export const CreateWorkItemNoteSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  body: z.string().describe("Note body (Markdown supported)"),
  internal: coerceBooleanStringDefault(false).describe(
    "Create as internal/confidential note (only visible to project members)"
  ),
  discussion_id: z
    .string()
    .optional()
    .describe(
      "Discussion ID to reply to (for threaded replies). If omitted, creates a new top-level note."
    ),
});

export const MoveWorkItemSchema = z.object({
  project_id: z.coerce
    .string()
    .describe("Project ID, URL-encoded project path, or group path of the source namespace"),
  iid: z.coerce.number().describe("The internal ID of the work item to move"),
  target_project_id: z.coerce
    .string()
    .describe("Project ID, URL-encoded project path, or group path of the target namespace"),
});

export const ListCustomFieldDefinitionsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  work_item_type: workItemTypeEnum
    .optional()
    .default("issue")
    .describe("The work item type to list custom field definitions for. Defaults to 'issue'."),
});

const emojiNameField = z
  .string()
  .describe("Name of the emoji without colons (e.g. 'thumbsup', 'rocket', 'eyes')");

// --- Emoji Reaction schemas (GraphQL: Work Items) ---

export const CreateWorkItemEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  name: emojiNameField,
});

export const DeleteWorkItemEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  name: emojiNameField,
});

export const CreateWorkItemNoteEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  note_id: z
    .string()
    .describe(
      "The GraphQL GID of the note (e.g. 'gid://gitlab/Note/123' from list_work_item_notes)"
    ),
  name: emojiNameField,
});

export const DeleteWorkItemNoteEmojiReactionSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  note_id: z
    .string()
    .describe(
      "The GraphQL GID of the note (e.g. 'gid://gitlab/Note/123' from list_work_item_notes)"
    ),
  name: emojiNameField,
});

export const ListWorkItemEmojiReactionsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
});

export const ListWorkItemNoteEmojiReactionsSchema = z.object({
  project_id: NamespaceIdOrPathSchema,
  iid: z.coerce.number().describe("The internal ID of the work item"),
  note_id: z
    .string()
    .describe(
      "The GraphQL GID of the note (e.g. 'gid://gitlab/Note/123' from list_work_item_notes)"
    ),
});

// --- Incident Timeline Event schemas ---

export const GetTimelineEventsSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  incident_iid: z.coerce.number().describe("The internal ID (IID) of the incident"),
});

export const CreateTimelineEventSchema = z.object({
  project_id: z.coerce.string().describe("Project ID or URL-encoded path"),
  incident_iid: z.coerce.number().describe("The internal ID (IID) of the incident"),
  note: z.string().describe("Description of the timeline event (Markdown supported)"),
  occurred_at: z
    .string()
    .describe("When the event occurred in ISO 8601 format (e.g. '2026-03-15T09:00:00.000Z')"),
  tag_names: z
    .array(
      z.enum([
        "Start time",
        "End time",
        "Impact detected",
        "Response initiated",
        "Impact mitigated",
        "Cause identified",
      ])
    )
    .optional()
    .describe(
      "Timeline event tags to attach. Available: 'Start time', 'End time', 'Impact detected', 'Response initiated', 'Impact mitigated', 'Cause identified'."
    ),
});
