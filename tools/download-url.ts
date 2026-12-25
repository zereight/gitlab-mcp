/** Signed URLs for the /downloads proxy, bound to one resource and to the caller's credential. */

import { URL } from "node:url";
import { getEffectiveAllowedProjectIds, sessionAuthStore } from "../auth/request-context.js";
import { getOAuthAccessToken } from "../auth/session-store.js";
import { GITLAB_API_URL } from "../config-api-url.js";
import {
  ENABLE_DYNAMIC_API_URL,
  GITLAB_JOB_TOKEN,
  GITLAB_PERSONAL_ACCESS_TOKEN,
  HOST,
  IS_OLD,
  MCP_SERVER_URL,
  PORT,
} from "../config.js";
import { createDownloadToken } from "../utils/download-token.js";
import { getEffectiveProjectId, rejectIfStrictProjectScope } from "./gitlab-request.js";

/**
 * Build a URL pointing to the download proxy endpoint.
 * Embeds an encrypted auth token (and API URL for dynamic routing)
 * from the current session so the URL works standalone.
 * @throws {ProjectAccessDeniedError} If the project is outside the effective allowlist
 */
export function buildDownloadUrl(
  type: string,
  projectId: string,
  params: Record<string, string>
): string {
  // Decoded once, like the /downloads proxy does, so both check the same value
  return buildSignedDownloadUrl(type, {
    ...params,
    project_id: getEffectiveProjectId(decodeURIComponent(projectId)),
  });
}

/**
 * Build a download proxy URL for a group resource (an upload in an epic, for example).
 * It never falls back to a default project: a group download is refused under strict
 * project scope, like the other group tools, and is otherwise not limited to the
 * project allowlist.
 */
export function buildGroupDownloadUrl(
  type: string,
  groupId: string,
  params: Record<string, string>
): string {
  rejectIfStrictProjectScope("download_attachment with group_id");
  return buildSignedDownloadUrl(type, { ...params, group_id: groupId });
}

function buildSignedDownloadUrl(type: string, resourceParams: Record<string, string>): string {
  const base =
    MCP_SERVER_URL || sessionAuthStore.getStore()?.publicBaseUrl || `http://${HOST}:${PORT}`;
  const baseUrl = new URL(base);
  // Preserve any path prefix (e.g. /gitlab-mcp) from the base URL
  const basePath = baseUrl.pathname.replace(/\/+$/, "");
  const safeBasePath = basePath ? `/${basePath.replace(/^\/+/, "")}` : "";
  const url = new URL(`${safeBasePath}/downloads/${type}`, baseUrl.origin);
  for (const [key, value] of Object.entries(resourceParams)) {
    url.searchParams.set(key, value);
  }
  // Embed auth (and apiUrl when dynamic routing is active) from current session or static config
  // Token is bound to the specific resource (type + params) to prevent URL tampering
  const resource = { type, params: resourceParams };
  const allowedProjectIds = getEffectiveAllowedProjectIds();
  const ctx = sessionAuthStore.getStore();
  if (ctx?.token) {
    const headerValue = ctx.header === "Authorization" ? `Bearer ${ctx.token}` : ctx.token;
    const apiUrl = ENABLE_DYNAMIC_API_URL && ctx.apiUrl !== GITLAB_API_URL ? ctx.apiUrl : undefined;
    url.searchParams.set(
      "_token",
      createDownloadToken(ctx.header, headerValue, allowedProjectIds, apiUrl, resource)
    );
  } else {
    // Fallback for SSE/static-token mode (no session auth context)
    // Priority matches buildAuthHeaders: OAuth > PAT > JOB token
    const staticToken = getOAuthAccessToken() || GITLAB_PERSONAL_ACCESS_TOKEN || GITLAB_JOB_TOKEN;
    if (staticToken) {
      let header: string;
      let headerValue: string;
      if (GITLAB_JOB_TOKEN && !GITLAB_PERSONAL_ACCESS_TOKEN && !getOAuthAccessToken()) {
        header = "JOB-TOKEN";
        headerValue = String(staticToken);
      } else if (IS_OLD && !getOAuthAccessToken()) {
        // OAuth tokens always use Bearer (see buildAuthHeaders)
        header = "Private-Token";
        headerValue = String(staticToken);
      } else {
        header = "Authorization";
        headerValue = `Bearer ${staticToken}`;
      }
      url.searchParams.set(
        "_token",
        createDownloadToken(header, headerValue, allowedProjectIds, undefined, resource)
      );
    }
  }
  return url.toString();
}
