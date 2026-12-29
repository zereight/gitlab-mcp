/** The health_check tool: token, GitLab version, and connection problems. */

import { URL } from "node:url";
import type { Response as UndiciResponse } from "undici";
import { getEffectiveApiUrl, getFetchConfig } from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import { HealthCheckSchema } from "../schemas.js";
import { SERVER_VERSION } from "../utils/server-version.js";
import {
  classifyHealthCheckTransportError,
  redactGitLabUrlCredentials,
} from "../utils/health-check-transport-error.js";
import { runWithoutTransientRetry } from "../utils/transient-retry.js";
import {
  authenticateWithJobTokenFallbackAsync,
  fetchGitLabVersionMetadata,
  isInsufficientUserScopeForbiddenAsync,
} from "./gitlab-request.js";

const USER_API_HEALTH_WARNING =
  "GET /api/v4/user returned 403 (insufficient scope). The token was accepted and other tools may still work. Grant read_user (classic) or User:Read (fine-grained) for whoami, my_issues, and version metadata.";

function healthCheckTransportErrorResult(error: unknown) {
  const failure = classifyHealthCheckTransportError(error);
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "error",
          authenticated: false,
          gitlab_url: redactGitLabUrlCredentials(getEffectiveApiUrl()),
          mcp_server_version: SERVER_VERSION,
          error: {
            kind: failure.kind,
            code: failure.code,
            message: failure.message,
            ...(failure.hint !== undefined ? { hint: failure.hint } : {}),
          },
        }),
      },
    ],
  };
}

export async function handleHealthCheckToolCall(params: { name: string; arguments: unknown }) {
  switch (params.name) {
    case "health_check": {
      HealthCheckSchema.parse(params.arguments ?? {});
      return runWithoutTransientRetry(async () => {
        const url = new URL(`${getEffectiveApiUrl()}/user`);
        const fetchConfig = getFetchConfig();
        let response: UndiciResponse;
        try {
          response = await fetch(url.toString(), fetchConfig);
        } catch (error: unknown) {
          return healthCheckTransportErrorResult(error);
        }
        let jobAuthenticated: boolean;
        try {
          jobAuthenticated = await authenticateWithJobTokenFallbackAsync(response);
        } catch (error: unknown) {
          return healthCheckTransportErrorResult(error);
        }
        // insufficient_scope and insufficient_granular_scope mean the token was accepted
        // but User API scope is missing.
        // Rate-limit and authentication-ban 403s stay unauthenticated.
        const insufficientUserScope =
          !jobAuthenticated && (await isInsufficientUserScopeForbiddenAsync(response));
        const authenticated = response.ok || jobAuthenticated || insufficientUserScope;
        const versionMetadata =
          authenticated && !insufficientUserScope ? await fetchGitLabVersionMetadata() : null;
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                status: authenticated ? "ok" : "error",
                authenticated,
                gitlab_url: redactGitLabUrlCredentials(getEffectiveApiUrl()),
                mcp_server_version: SERVER_VERSION,
                ...(insufficientUserScope ? { user_api_warning: USER_API_HEALTH_WARNING } : {}),
                ...(versionMetadata ?? {}),
              }),
            },
          ],
        };
      });
    }

    default:
      throw new Error(`Unknown tool: ${params.name}`);
  }
}
