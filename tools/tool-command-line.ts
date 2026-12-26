/**
 * The command line that runs one tool: `zereight-mcp-gitlab tool <name> --flag value`.
 *
 * tools/replay-command.ts writes this command line into compacted MCP replies and cli/args.ts
 * parses it. Both read the names and the flag spelling from here, so tool results do not
 * depend on cli/.
 */

export const CLI_BINARY = "zereight-mcp-gitlab";
/** The CLI command that runs a registry tool by name. */
export const TOOL_COMMAND = "tool";
/** The flag that carries nested and array arguments as one JSON object. */
export const ARGS_JSON_FLAG = "args-json";

export interface JsonSchemaProperty {
  readonly type?: unknown;
  readonly description?: unknown;
}

export interface JsonObjectSchema {
  readonly type?: unknown;
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[];
  readonly description?: unknown;
}

export function kebabToSnake(value: string): string {
  return value.replace(/-/g, "_");
}

export function snakeToKebab(value: string): string {
  return value.replace(/_/g, "-");
}

export function readObjectSchema(schema: unknown): JsonObjectSchema {
  if (!isObject(schema)) {
    return {};
  }
  const propertiesValue = schema.properties;
  const requiredValue = schema.required;
  const properties = isObject(propertiesValue)
    ? Object.fromEntries(
        Object.entries(propertiesValue).flatMap(([key, value]) =>
          isObject(value) ? [[key, value]] : []
        )
      )
    : undefined;
  const required = Array.isArray(requiredValue)
    ? requiredValue.filter((item): item is string => typeof item === "string")
    : undefined;
  return {
    type: schema.type,
    properties,
    required,
    description: schema.description,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
