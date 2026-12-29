import { getMcpAppResourceUriForTool, MCP_APP_RESOURCE_URI_META_KEY } from "./mcp-app-links.js";
import {
  LIST_SUMMARY_ARGUMENT,
  LIST_SUMMARY_ARGUMENT_DEFAULT_TRUE_DESCRIPTION,
  LIST_SUMMARY_ARGUMENT_DESCRIPTION,
  toolAcceptsDecoratedSummary,
  toolUsesListSummaryDefault,
} from "../utils/list-summary.js";

export interface ListedToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  confirmationHint?: boolean;
  openWorldHint: boolean;
}

export interface ListedToolDecorationContext {
  readonly readOnlyToolNames: ReadonlySet<string>;
  readonly destructiveToolNames: ReadonlySet<string>;
  readonly approveToolNames: ReadonlySet<string>;
  readonly jmespathArgument: string;
  readonly jmespathArgumentDescription: string;
  /** GITLAB_MCP_LIST_SUMMARY_DEFAULT: an omitted `summary` on tools that pass toolUsesListSummaryDefault means true. */
  readonly listSummaryDefault?: boolean;
  /** GITLAB_ENABLE_MCP_APPS: attach `_meta.ui` links for MCP Apps-enabled tools. */
  readonly enableMcpApps?: boolean;
  /**
   * GITLAB_TOOL_PROFILE=micro: shorten verbose tool and property descriptions while keeping
   * all parameter names, types, enums, defaults, and required fields intact.
   */
  readonly compactSchemas?: boolean;
}

export interface ListedToolUiMeta {
  readonly ui: {
    readonly resourceUri: string;
  };
  readonly [MCP_APP_RESOURCE_URI_META_KEY]: string;
}

const CONFIRMED_ARGUMENT = "_confirmed";
const CONFIRMED_ARGUMENT_DESCRIPTION =
  "Set to true to confirm execution of this approval-required tool.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...schema };
  if ("$schema" in clone) {
    delete clone.$schema;
  }
  return clone;
}

function withConfirmedArgument(
  schema: Record<string, unknown>,
  toolName: string,
  context: ListedToolDecorationContext
): Record<string, unknown> {
  if (!context.approveToolNames.has(toolName) || !isRecord(schema.properties)) {
    return schema;
  }
  return {
    ...schema,
    properties: {
      ...schema.properties,
      [CONFIRMED_ARGUMENT]: {
        type: "boolean",
        description: CONFIRMED_ARGUMENT_DESCRIPTION,
      },
    },
  };
}

function withJmespathArgument(
  schema: Record<string, unknown>,
  context: ListedToolDecorationContext
): Record<string, unknown> {
  const properties = isRecord(schema.properties) ? { ...schema.properties } : {};
  if (context.jmespathArgument in properties) {
    return schema;
  }
  properties[context.jmespathArgument] = {
    type: "string",
    description: context.jmespathArgumentDescription,
  };
  return { ...schema, properties };
}

function withSummaryArgument(
  schema: Record<string, unknown>,
  toolName: string,
  context: ListedToolDecorationContext
): Record<string, unknown> {
  if (!toolAcceptsDecoratedSummary(toolName) || !isRecord(schema.properties)) {
    return schema;
  }
  if (LIST_SUMMARY_ARGUMENT in schema.properties) {
    return schema;
  }
  return {
    ...schema,
    properties: {
      ...schema.properties,
      [LIST_SUMMARY_ARGUMENT]: {
        type: "boolean",
        description:
          context.listSummaryDefault === true && toolUsesListSummaryDefault(toolName)
            ? LIST_SUMMARY_ARGUMENT_DEFAULT_TRUE_DESCRIPTION
            : LIST_SUMMARY_ARGUMENT_DESCRIPTION,
      },
    },
  };
}

const MICRO_MAX_TOOL_DESCRIPTION_CHARS = 140;
const MICRO_MAX_PROPERTY_DESCRIPTION_CHARS = 60;

function compactDescriptionText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  // Linear scan for the first sentence boundary (no backtracking regex).
  let sentenceEnd = -1;
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === "." || ch === "!" || ch === "?") {
      const next = normalized[i + 1];
      if (next === undefined || next === " ") {
        sentenceEnd = i + 1;
        break;
      }
    }
  }
  const candidate = sentenceEnd > 0 ? normalized.slice(0, sentenceEnd) : normalized;
  if (candidate.length <= maxChars) {
    return candidate;
  }
  return `${candidate.slice(0, maxChars - 1).trimEnd()}…`;
}

function compactInputSchemaDescriptions(schema: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(schema.properties)) {
    return schema;
  }
  const compactedProperties: Record<string, unknown> = {};
  for (const [key, propValue] of Object.entries(schema.properties)) {
    if (isRecord(propValue) && typeof propValue.description === "string") {
      compactedProperties[key] = {
        ...propValue,
        description: compactDescriptionText(
          propValue.description,
          MICRO_MAX_PROPERTY_DESCRIPTION_CHARS
        ),
      };
    } else {
      compactedProperties[key] = propValue;
    }
  }
  return {
    ...schema,
    properties: compactedProperties,
  };
}

function decorateInputSchema(
  schema: unknown,
  toolName: string,
  context: ListedToolDecorationContext
): Record<string, unknown> | undefined {
  if (!isRecord(schema)) {
    return undefined;
  }
  const decorated = withSummaryArgument(
    withJmespathArgument(withConfirmedArgument(cloneSchema(schema), toolName, context), context),
    toolName,
    context
  );
  return context.compactSchemas ? compactInputSchemaDescriptions(decorated) : decorated;
}

export function decorateToolForList<
  T extends { readonly name: string; readonly description?: string; inputSchema?: unknown },
>(
  tool: T,
  context: ListedToolDecorationContext
): T & { annotations: ListedToolAnnotations; _meta?: ListedToolUiMeta } {
  const inputSchema = decorateInputSchema(tool.inputSchema, tool.name, context);
  const compactTool =
    context.compactSchemas && typeof tool.description === "string"
      ? {
          ...tool,
          description: compactDescriptionText(tool.description, MICRO_MAX_TOOL_DESCRIPTION_CHARS),
        }
      : tool;

  const annotations: ListedToolAnnotations = { openWorldHint: true };
  if (context.readOnlyToolNames.has(tool.name)) {
    annotations.readOnlyHint = true;
  }
  if (context.destructiveToolNames.has(tool.name)) {
    annotations.destructiveHint = true;
  }
  if (context.approveToolNames.has(tool.name)) {
    annotations.confirmationHint = true;
  }

  const uiResourceUri =
    context.enableMcpApps === true ? getMcpAppResourceUriForTool(tool.name) : undefined;
  const uiMeta: ListedToolUiMeta | undefined =
    uiResourceUri !== undefined
      ? {
          ui: { resourceUri: uiResourceUri },
          [MCP_APP_RESOURCE_URI_META_KEY]: uiResourceUri,
        }
      : undefined;

  if (inputSchema && uiMeta) {
    return { ...compactTool, inputSchema, annotations, _meta: uiMeta };
  }
  if (inputSchema) {
    return { ...compactTool, inputSchema, annotations };
  }
  if (uiMeta) {
    return { ...compactTool, annotations, _meta: uiMeta };
  }
  return { ...compactTool, annotations };
}

export function decorateToolsForList<
  T extends { readonly name: string; readonly description?: string; inputSchema?: unknown },
>(
  tools: readonly T[],
  context: ListedToolDecorationContext
): Array<ReturnType<typeof decorateToolForList<T>>> {
  return tools.map(tool => decorateToolForList(tool, context));
}

export function createListedToolsCache<TInput, TOutput>(
  decorate: (tools: readonly TInput[]) => readonly TOutput[]
): (tools: readonly TInput[], revision: number) => readonly TOutput[] {
  const cache: { tools?: readonly TOutput[]; revision: number } = { revision: -1 };
  return function getListedTools(tools: readonly TInput[], revision: number): readonly TOutput[] {
    if (cache.tools !== undefined && cache.revision === revision) {
      return cache.tools;
    }
    const decorated = decorate(tools);
    cache.tools = decorated;
    cache.revision = revision;
    return decorated;
  };
}
