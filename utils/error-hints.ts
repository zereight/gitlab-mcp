const NEXT_PREFIX = "\nNext: ";

// Shared with the lookups that already know a group was not found (see withRecoveryHint).
export const GROUP_NOT_FOUND_HINT =
  "check group_id (numeric ID or URL-encoded path such as parent%2Fchild) and that the token can read the group.";

// Shared with the lookups that already know a project was not found (see withRecoveryHint).
// A namespace lookup that fails with "404 Group Not Found" (group:<path>, or a missing project
// path that falls back to a group lookup) gets it too: that caller has no iid to check.
export const PROJECT_NOT_FOUND_HINT =
  "check project_id (numeric ID or group%2Fproject) and that the token can read the project.";

// The generic 404 hint, for a 404 whose body does not name the missing resource.
export const PROJECT_ID_NOT_FOUND_HINT =
  "check project_id (numeric ID or group%2Fproject) and the resource iid.";

// Lookups that take a branch, commit, file, or tag name instead of an iid. GitLab answers a missing
// one with a body such as "404 Branch Not Found", and the generic hint would ask for an iid instead.
// Each one names the list tool that shows the names that do exist.
export const BRANCH_NOT_FOUND_HINT =
  "check that the branch exists in this project and that its name matches exactly; list_branches lists them.";
export const COMMIT_NOT_FOUND_HINT =
  "check that the SHA, branch, or tag exists in this project; list_commits lists the commits on a branch.";
export const FILE_NOT_FOUND_HINT =
  "check file_path and ref for this project; get_repository_tree lists the paths at a ref.";
export const TAG_NOT_FOUND_HINT =
  "check that the tag exists in this project and that tag_name matches exactly; list_tags lists them.";

// Labels, wiki pages, and CI/CD variables are addressed by name, slug, or key, not by iid.
// GitLab answers a missing one with "404 Label Not Found", "404 Wiki Page Not Found",
// "404 Variable Not Found" (project), or "404 GroupVariable Not Found" (group).
export const LABEL_NOT_FOUND_HINT =
  "check that the label exists in this project and that label_id (ID or title) matches exactly; list_labels lists them.";
export const WIKI_PAGE_NOT_FOUND_HINT =
  "check that the wiki page exists and that slug matches exactly; list_wiki_pages or list_group_wiki_pages lists them.";
export const VARIABLE_NOT_FOUND_HINT =
  "check that the variable exists and that key matches exactly, including filter.environment_scope when set; list_project_variables or list_group_variables lists them.";

// A create call whose name or source branch is already taken. GitLab answers 400, 409 or 422
// with a body such as "Label already exists" or "has already been taken". No single update tool
// fits every resource (a branch or merge request has none), so the hint names the lookup instead.
export const ALREADY_EXISTS_HINT =
  "the resource already exists; look it up with the matching list or get tool and reuse it, or pick a different name.";

const ALREADY_EXISTS_STATUS = /^GitLab API error: (?:400|409|422) /;
const ALREADY_EXISTS_BODY = /already (?:exists|been taken)/i;

export function hasRecoveryHint(message: string): boolean {
  return message.includes(NEXT_PREFIX);
}

export function recoveryHintFor(message: string): string | undefined {
  if (/^Access denied:/i.test(message)) {
    return undefined;
  }
  if (/is not available on this server/i.test(message)) {
    if (/slim tool profile/i.test(message) || /cannot activate/i.test(message)) {
      return undefined;
    }
    if (/discover_tools|GITLAB_TOOLSETS|GITLAB_TOOLS/.test(message)) {
      return "call discover_tools with the category, or add it to GITLAB_TOOLSETS.";
    }
  }
  // Before the 401/403 checks: a duplicate body can quote an existing IID such as "!401", which
  // would otherwise match \b401\b. The status prefix keeps genuine 401/403 responses out of here.
  if (ALREADY_EXISTS_STATUS.test(message) && ALREADY_EXISTS_BODY.test(message)) {
    return ALREADY_EXISTS_HINT;
  }
  if (/\b401\b/.test(message) || /unauthorized/i.test(message)) {
    return "set GITLAB_PERSONAL_ACCESS_TOKEN (or run `zereight-mcp-gitlab auth`) and retry.";
  }
  if (/rate limit/i.test(message)) {
    return "wait and retry; lower per_page or paginate if the client is bursting.";
  }
  if (
    /\b403\b/.test(message) ||
    /forbidden/i.test(message) ||
    /insufficient_scope/i.test(message)
  ) {
    return "check token scopes and GITLAB_PERMISSION_MODE; grant read_user or User:Read for whoami.";
  }
  if (/\b404\b/.test(message) || /404 not found/i.test(message)) {
    // GitLab's body names the missing group ("404 Group Not Found"). Group tools take
    // group_id, so the project_id hint below would name the wrong argument.
    if (/404 Group Not Found/i.test(message)) {
      return GROUP_NOT_FOUND_HINT;
    }
    // A missing project has no iid to check, so the generic hint's "resource iid" does not apply.
    if (/404 Project Not Found/i.test(message)) {
      return PROJECT_NOT_FOUND_HINT;
    }
    // Name-addressed lookups: the body names the missing branch, commit, file, or tag.
    if (/404 Branch Not Found/i.test(message)) {
      return BRANCH_NOT_FOUND_HINT;
    }
    if (/404 Commit Not Found/i.test(message)) {
      return COMMIT_NOT_FOUND_HINT;
    }
    if (/404 File Not Found/i.test(message)) {
      return FILE_NOT_FOUND_HINT;
    }
    if (/404 Tag Not Found/i.test(message)) {
      return TAG_NOT_FOUND_HINT;
    }
    // Name-, slug-, and key-addressed lookups: the generic hint would ask for an iid.
    if (/404 Label Not Found/i.test(message)) {
      return LABEL_NOT_FOUND_HINT;
    }
    if (/404 Wiki Page Not Found/i.test(message)) {
      return WIKI_PAGE_NOT_FOUND_HINT;
    }
    // Project variables use "Variable"; group variables use "GroupVariable" with no space.
    if (/404 Variable Not Found/i.test(message) || /404 GroupVariable Not Found/i.test(message)) {
      return VARIABLE_NOT_FOUND_HINT;
    }
    return PROJECT_ID_NOT_FOUND_HINT;
  }
  return undefined;
}

/**
 * Adds a site-specific hint to a message on the same "\nNext: " line that
 * appendRecoveryHint adds at the tool-call boundary. The message stays a prefix
 * of the result, and a message that already has a hint comes back unchanged.
 */
export function withRecoveryHint(message: string, hint: string): string {
  if (hasRecoveryHint(message)) {
    return message;
  }
  return `${message}${NEXT_PREFIX}${hint}`;
}

export function appendRecoveryHint(message: string): string {
  if (hasRecoveryHint(message)) {
    return message;
  }
  const hint = recoveryHintFor(message);
  if (hint === undefined) {
    return message;
  }
  return `${message}${NEXT_PREFIX}${hint}`;
}
