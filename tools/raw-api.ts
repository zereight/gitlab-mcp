/**
 * execute_graphql and gitlab_api_request: tools that send a query or path the caller
 * wrote, so each checks the request itself before it is sent.
 */

import { URL } from "node:url";
import type { Logger } from "pino";
import { fetch as undiciFetch } from "undici";
import { isTrustedGitLabRedirectHost } from "../auth/gitlab-hosts.js";
import {
  BASE_HEADERS,
  buildAuthHeaders,
  getEffectiveAllowedProjectIds,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import {
  getGitlabGraphqlUrlOverride,
  GITLAB_MASKING_ENABLED,
  GITLAB_PERMISSION_MODE,
} from "../config.js";
import { ExecuteGraphQLSchema } from "../schemas.js";
import {
  createGraphQLAuditFailure,
  graphqlPayloadHasErrors,
  markToolResultAsAuditFailure,
} from "../utils/audit-log.js";
import {
  graphqlQueryContainsDeleteOperation,
  graphqlQueryContainsWriteOperation,
  graphqlQuerySecretFields,
} from "../utils/graphql-query.js";
import { describeFetchTransportError } from "../utils/health-check-transport-error.js";
import { redactUrlSecretsInErrorMessage, redactUrlSecretsInText } from "../utils/redact-url.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import {
  executeGitLabApiRequestAsync,
  GitLabApiRequestHttpError,
  GitLabApiRequestInputError,
} from "./gitlab-api-request.js";
import {
  GitLabApiError,
  handleGitLabError,
  rejectIfProjectScopedDeployment,
} from "./gitlab-request.js";

export async function handleRawApiToolCall(
  params: { name: string; arguments: unknown },
  logger: Logger
) {
  switch (params.name) {
    case "execute_graphql": {
      rejectIfProjectScopedDeployment("execute_graphql");
      const args = ExecuteGraphQLSchema.parse(params.arguments);
      if (GITLAB_PERMISSION_MODE === "readonly" && graphqlQueryContainsWriteOperation(args.query)) {
        throw new Error(
          "execute_graphql does not allow mutation or subscription operations in read-only mode"
        );
      }
      if (GITLAB_PERMISSION_MODE === "modify" && graphqlQueryContainsDeleteOperation(args.query)) {
        throw new Error("execute_graphql does not allow destructive mutations in modify mode");
      }
      const secretFields = graphqlQuerySecretFields(args.query);
      if (secretFields === null) {
        throw new ToolInputError(
          "execute_graphql could not parse the query to check it for credential fields. Send a single valid GraphQL document."
        );
      }
      if (secretFields.length > 0) {
        throw new ToolInputError(
          `execute_graphql does not return credential fields (${secretFields.join(", ")}). Remove them from the query; create_pipeline_trigger returns a new trigger token once.`
        );
      }
      const apiUrl = new URL(getEffectiveApiUrl());
      // Build GraphQL endpoint preserving any instance subpath (e.g. /gitlab)
      const restPath = apiUrl.pathname || ""; // e.g. /api/v4 or /gitlab/api/v4
      const idx = restPath.lastIndexOf("/api/v4");
      const prefix = idx >= 0 ? restPath.slice(0, idx) : "";
      const graphqlUrl = getGitlabGraphqlUrlOverride() || `${apiUrl.origin}${prefix}/api/graphql`;

      // Add timeout to avoid hanging requests
      const controller = new AbortController();
      const timeoutMs = 45000;
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      logger.info({ endpoint: redactUrlSecretsInText(graphqlUrl) }, "execute_graphql request");
      try {
        const response = await fetch(graphqlUrl, {
          ...getFetchConfig(),
          method: "POST",
          headers: {
            ...BASE_HEADERS,
            ...buildAuthHeaders(),
          },
          body: JSON.stringify({ query: args.query, variables: args.variables || {} }),
          signal: controller.signal as any,
        });
        if (!response.ok) {
          await handleGitLabError(response);
        }
        // GitLab returns only the selected fields, and credential fields were refused
        // above by field name. Response keys are aliases chosen by the caller, so they
        // are not filtered here: `token: currentUser { username }` is a safe selection.
        const json = await response.json();
        const graphqlResult = {
          content: [{ type: "text", text: JSON.stringify(json) }],
        };
        if (graphqlPayloadHasErrors(json)) {
          markToolResultAsAuditFailure(graphqlResult, createGraphQLAuditFailure());
        }
        return graphqlResult;
      } catch (err) {
        // Returned as data, not isError, so the central error redaction does not see it.
        const message = describeFetchTransportError(err) ?? redactUrlSecretsInErrorMessage(err);
        const graphqlFailure = {
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: `GraphQL request failed: ${message}` }),
            },
          ],
        };
        markToolResultAsAuditFailure(graphqlFailure, err);
        return graphqlFailure;
      } finally {
        clearTimeout(timeout);
      }
    }

    case "gitlab_api_request": {
      try {
        return await executeGitLabApiRequestAsync({
          args: params.arguments,
          apiBaseUrl: getEffectiveApiUrl(),
          permissionMode: GITLAB_PERMISSION_MODE,
          allowedProjectIds: getEffectiveAllowedProjectIds(),
          responseMaskingEnabled: GITLAB_MASKING_ENABLED,
          fetchImpl: fetch,
          unauthenticatedFetchImpl: undiciFetch,
          isTrustedRedirectHost: isTrustedGitLabRedirectHost,
          fetchConfig: getFetchConfig,
        });
      } catch (error) {
        if (error instanceof GitLabApiRequestInputError) {
          throw new ToolInputError(error.message);
        }
        if (error instanceof GitLabApiRequestHttpError) {
          // Carry the HTTP fields (status, Retry-After) into the tool error result.
          const apiError = new GitLabApiError(error.message);
          apiError.status = error.status;
          apiError.retryAfter = error.retryAfter;
          throw apiError;
        }
        throw error;
      }
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
