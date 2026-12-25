/** Input schema of gitlab_api_request. tools/registry.ts lists it without loading the handler. */

import { z } from "zod";

/**
 * Methods this tool will send. HEAD is omitted: callers do not need it, and
 * a smaller allowlist is easier to gate. DELETE stays in the schema so
 * `modify` can reject it at call time instead of hiding the whole tool.
 */
export const GITLAB_API_REQUEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

export type GitLabApiRequestMethod = (typeof GITLAB_API_REQUEST_METHODS)[number];

const QUERY_SCALAR = z.union([z.string(), z.number(), z.boolean()]);

export const GitLabApiRequestSchema = z.object({
  method: z
    .enum(GITLAB_API_REQUEST_METHODS)
    .optional()
    .describe(
      "HTTP method. Defaults to GET. Non-GET requires a permission mode that allows writes. DELETE is rejected in modify mode."
    ),
  path: z
    .string()
    .min(1)
    .describe(
      "Path relative to /api/v4, such as projects/1 or /projects/1/issues. Absolute URLs are rejected."
    ),
  query: z
    .record(z.string(), z.union([QUERY_SCALAR, z.array(QUERY_SCALAR)]))
    .optional()
    .describe("Query string parameters. Arrays are repeated as separate keys."),
  body: z
    .unknown()
    .optional()
    .describe("JSON request body for POST, PUT, PATCH, and DELETE. Rejected on GET."),
  response_encoding: z
    .enum(["text", "base64"])
    .optional()
    .describe(
      'Response encoding. Defaults to text. Use \'base64\' only for GET requests with response masking disabled. In Base64 mode, a successful response returns `{"content":"<base64>","encoding":"base64"}` in a text block. This mode rejects bodies that parse as JSON or would be changed by credential redaction. If `GITLAB_MCP_COMPACT_RESULTS` is enabled or `gitlab_api_request` is listed in `GITLAB_MCP_COMPACT_TOOLS`, oversized Base64 replies are compacted to a preview.'
    ),
});

export type GitLabApiRequestArgs = z.infer<typeof GitLabApiRequestSchema>;
