/** Startup wiring between the shared GitLab request helpers and the tool modules. */

import type { Logger } from "pino";
import { getEffectiveAllowedProjectIds } from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import {
  getConfig,
  GITLAB_DOWNLOAD_DIR,
  GITLAB_MCP_OAUTH,
  GITLAB_MCP_STATE_DIR,
  GITLAB_PERMISSION_MODE,
  GITLAB_PROJECT_ID,
  IS_REMOTE,
  OAUTH_STATELESS_MODE,
  REMOTE_AUTHORIZATION,
} from "../config.js";
import { maskedByHandler } from "../masking/index.js";
import { resolveLocalStateDir } from "../state/store.js";
import { GROUP_NOT_FOUND_HINT, PROJECT_NOT_FOUND_HINT } from "../utils/error-hints.js";
import { configureBranchTools } from "./branches.js";
import { configureCiTools } from "./ci.js";
import { configureCommitTools } from "./commits.js";
import { configureDependencyProxyTools } from "./dependency-proxy.js";
import { configureDeploymentTools } from "./deployments.js";
import { createIssueNote } from "./discussions.js";
import { buildDownloadUrl } from "./download-url.js";
import { configureDraftNoteTools } from "./draft-notes.js";
import { configureEmojiReactionTools } from "./emoji-reactions.js";
import { configureEnvironmentTools } from "./environments.js";
import { configureEventTools } from "./events.js";
import { configureForensicsTools } from "./forensics.js";
import {
  downloadRedirectOptions,
  executeGitLabGraphQL,
  executeGraphQL,
  fetchGitLabInstanceVersion,
  getDefaultBranchRef,
  getEffectiveProjectId,
  getGraphQLUrl,
  GitLabApiError,
  handleGitLabError,
  handleGitLabErrorWithNotFoundHint,
  ProjectAccessDeniedError,
  rejectIfProjectScopedDeployment,
  rejectIfStrictProjectScope,
  resolveProjectFullPath,
  throwUserApiScopeErrorUnlessRateLimitedAsync,
} from "./gitlab-request.js";
import { configureIssueLinkTools } from "./issue-links.js";
import { configureIssueTools } from "./issues.js";
import { configureIterationTools } from "./iterations.js";
import { configureLabelTools } from "./labels.js";
import { configureMergeRequestDependencyTools } from "./merge-request-dependencies.js";
import { configureMilestoneTools } from "./milestones.js";
import { configureNamespaceTools } from "./namespaces.js";
import { configureOrbitTools } from "./orbit.js";
import { configurePipelineScheduleTools } from "./pipeline-schedules.js";
import { configurePipelineTriggerTools } from "./pipeline-triggers.js";
import { configurePipelineTools } from "./pipelines.js";
import { configureProjectTools } from "./projects.js";
import { configureReleaseTools } from "./releases.js";
import { configureRepositoryFileTools } from "./repository-files.js";
import { configureRunnerTools } from "./runners.js";
import { configureSearchTools } from "./search.js";
import { configureSnippetTools } from "./snippets.js";
import { configureTagTools } from "./tags.js";
import { configureTimeTrackingTools } from "./time-tracking.js";
import { configureTodoTools } from "./todos.js";
import { configureUserTools } from "./users.js";
import { configureVariableTools } from "./variables.js";
import { configureVulnerabilityTools } from "./vulnerabilities.js";
import { configureWebhookTools } from "./webhooks.js";
import { configureWikiTools } from "./wiki.js";
import {
  configureWorkItemTools,
  resolveProjectOrGroupPath,
  resolveWorkItemGID,
} from "./work-items.js";

const GITLAB_REPO_FILE_ENCODING =
  getConfig("repo-file-encoding", "GITLAB_REPO_FILE_ENCODING", "text") === "base64"
    ? "base64"
    : "text";

/**
 * Hands the shared request helpers to every tool module. Call once at startup, before the
 * first tool call. `getFetch` reads the live binding, because the cookie reload replaces it.
 */
export function configureTools({ logger }: { readonly logger: Logger }): void {
  configureWikiTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfStrictProjectScope,
  });
  configureMilestoneTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfStrictProjectScope,
  });
  configureLabelTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
  });
  configureMergeRequestDependencyTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
  });
  configureTagTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
  });
  configureVariableTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfProjectScopedDeployment,
  });
  configureWebhookTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfStrictProjectScope,
  });
  configureSnippetTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    isProjectScopeActive: () => getEffectiveAllowedProjectIds().length > 0 || !!GITLAB_PROJECT_ID,
  });
  configureTodoTools({
    getFetch: () => fetch,
    handleGitLabError,
    rejectIfStrictProjectScope,
  });
  configureEventTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfStrictProjectScope,
  });
  configureNamespaceTools({
    getFetch: () => fetch,
    handleGitLabError,
    rejectIfStrictProjectScope,
  });
  configureWorkItemTools({
    getFetch: () => fetch,
    handleGitLabError,
    handleGitLabErrorWithNotFoundHint,
    getEffectiveProjectId,
    executeGraphQL,
    getGraphQLUrl,
  });
  configureIterationTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfStrictProjectScope,
    executeGraphQL,
    resolveProjectOrGroupPath,
  });
  configurePipelineScheduleTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
  });
  configureOrbitTools({
    getFetch: () => fetch,
    handleGitLabError,
    rejectIfProjectScopedDeployment,
  });
  configureTimeTrackingTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
  });
  configureReleaseTools({
    getFetch: () => fetch,
    handleGitLabError,
    handleGitLabErrorWithNotFoundHint,
    getEffectiveProjectId,
    buildDownloadUrl,
    downloadRedirectOptions,
    isRemote: IS_REMOTE,
  });
  configurePipelineTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
    buildDownloadUrl,
    downloadRedirectOptions,
    isRemote: IS_REMOTE,
    isReadonly: GITLAB_PERMISSION_MODE === "readonly",
    downloadDir: GITLAB_DOWNLOAD_DIR,
  });
  configureSearchTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfStrictProjectScope,
  });
  configureVulnerabilityTools({
    executeGraphQL,
    resolveProjectFullPath,
    createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
    projectNotFoundHint: PROJECT_NOT_FOUND_HINT,
  });
  configureCiTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    executeGraphQL,
    executeGitLabGraphQL,
    rejectIfStrictProjectScope,
    createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
    logger,
  });
  configureDeploymentTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  });
  configureEnvironmentTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  });
  configureIssueLinkTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
  });
  configurePipelineTriggerTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  });
  configureRunnerTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    hasDefaultProject: () => Boolean(GITLAB_PROJECT_ID),
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
    createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
  });
  configureDraftNoteTools({
    getFetch: () => fetch,
    getEffectiveProjectId,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
    fetchGitLabInstanceVersion,
  });
  configureCommitTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
  });
  configureBranchTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    getDefaultBranchRef,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
  });
  configureUserTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfStrictProjectScope,
    throwUserApiScopeErrorUnlessRateLimitedAsync,
  });
  configureEmojiReactionTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    executeGraphQL,
    resolveWorkItemGID,
    createProjectAccessDeniedError: message => new ProjectAccessDeniedError(message),
  });
  configureProjectTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    rejectIfProjectScopedDeployment,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
    logger,
  });
  configureRepositoryFileTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    getDefaultBranchRef,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
    getRepoFileEncoding: () => GITLAB_REPO_FILE_ENCODING,
    getPermissionMode: () => GITLAB_PERMISSION_MODE,
    maskedByHandler,
  });
  configureIssueTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
    throwUserApiScopeErrorUnlessRateLimitedAsync,
    createIssueNote,
  });
  configureDependencyProxyTools({
    getFetch: () => fetch,
    handleGitLabError,
    rejectIfProjectScopedDeployment,
    executeGraphQL,
    groupNotFoundHint: GROUP_NOT_FOUND_HINT,
  });

  const isMultiUserRemote = IS_REMOTE && (REMOTE_AUTHORIZATION || GITLAB_MCP_OAUTH);
  const resolvedForensicsStateDir = (() => {
    if (isMultiUserRemote) {
      if (GITLAB_MCP_STATE_DIR?.trim()) {
        logger.warn(
          "GITLAB_MCP_STATE_DIR is ignored for forensics local state in multi-user remote mode (REMOTE_AUTHORIZATION / GITLAB_MCP_OAUTH) to prevent cross-user cache sharing"
        );
      }
      return undefined;
    }
    return resolveLocalStateDir({
      stateDir: GITLAB_MCP_STATE_DIR,
      statelessMode: OAUTH_STATELESS_MODE,
      warn: message => logger.warn(message),
    });
  })();
  configureForensicsTools({
    getFetch: () => fetch,
    handleGitLabError,
    getEffectiveProjectId,
    getDefaultBranchRef,
    createGitLabApiError: (message, response) => new GitLabApiError(message, response),
    maskedByHandler,
    getLocalStateDir: () => resolvedForensicsStateDir,
    warn: message => logger.warn(message),
  });
}
