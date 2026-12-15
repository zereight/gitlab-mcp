/**
 * Namespace tools: list_namespaces, get_namespace and verify_namespace.
 *
 * index.ts owns the request plumbing these handlers use (the auth-retry fetch, GitLab
 * error handling, the strict project scope guard) and hands it over once with
 * configureNamespaceTools(). The fetch is read at call time, since index.ts replaces it
 * when the cookie jar reloads.
 */
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  GetNamespaceSchema,
  GitLabNamespaceExistsResponseSchema,
  GitLabNamespaceSchema,
  ListNamespacesSchema,
  VerifyNamespaceSchema,
} from "../schemas.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface NamespaceToolDeps {
  /** The auth-retry fetch from index.ts, re-read on every call because it is reassigned. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  rejectIfStrictProjectScope: (toolName: string) => void;
}

let deps: NamespaceToolDeps | undefined;

export function configureNamespaceTools(next: NamespaceToolDeps): void {
  deps = next;
}

function requireDeps(): NamespaceToolDeps {
  if (!deps) {
    throw new Error("Namespace tools used before configureNamespaceTools()");
  }
  return deps;
}

const fetch: FetchFn = (input, init) => requireDeps().getFetch()(input, init);

function handleGitLabError(response: UndiciResponse): Promise<void> {
  return requireDeps().handleGitLabError(response);
}

function rejectIfStrictProjectScope(toolName: string): void {
  requireDeps().rejectIfStrictProjectScope(toolName);
}

export interface NamespaceToolCallParams {
  name: string;
  arguments: unknown;
}

export interface NamespaceToolResult {
  content: Array<{ type: "text"; text: string }>;
}

export async function handleNamespaceToolCall(
  params: NamespaceToolCallParams
): Promise<NamespaceToolResult> {
  switch (params.name) {
    case "list_namespaces": {
      rejectIfStrictProjectScope("list_namespaces");
      const args = ListNamespacesSchema.parse(params.arguments);
      const url = new URL(`${getEffectiveApiUrl()}/namespaces`);

      if (args.search) {
        url.searchParams.append("search", args.search);
      }
      if (args.page) {
        url.searchParams.append("page", args.page.toString());
      }
      if (args.per_page) {
        url.searchParams.append("per_page", args.per_page.toString());
      }
      if (args.owned) {
        // GitLab's namespaces API calls this filter owned_only and ignores `owned`
        url.searchParams.append("owned_only", args.owned.toString());
      }

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = await response.json();
      const namespaces = z.array(GitLabNamespaceSchema).parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(namespaces) }],
      };
    }

    case "get_namespace": {
      rejectIfStrictProjectScope("get_namespace");
      const args = GetNamespaceSchema.parse(params.arguments);
      const url = new URL(
        `${getEffectiveApiUrl()}/namespaces/${encodeGitLabPathSegment(args.namespace_id)}`
      );

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = await response.json();
      const namespace = GitLabNamespaceSchema.parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(namespace) }],
      };
    }

    case "verify_namespace": {
      rejectIfStrictProjectScope("verify_namespace");
      const args = VerifyNamespaceSchema.parse(params.arguments);
      const url = new URL(
        `${getEffectiveApiUrl()}/namespaces/${encodeGitLabPathSegment(args.path)}/exists`
      );
      if (args.parent_id !== undefined) url.searchParams.set("parent_id", String(args.parent_id));

      const response = await fetch(url.toString(), {
        ...getFetchConfig(),
      });

      await handleGitLabError(response);
      const data = await response.json();
      const namespaceExists = GitLabNamespaceExistsResponseSchema.parse(data);

      return {
        content: [{ type: "text", text: JSON.stringify(namespaceExists) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
