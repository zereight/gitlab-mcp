import { ToolInputError } from "./tool-input-error.js";

const GITLAB_DRAFT_TITLE_PREFIX_RE = /^(?:\[draft\]|\(draft\)|draft:)/i;
const GITLAB_DRAFT_TITLE_STRIP_RE = /^(?:\s*(?:\[draft\]|\(draft\)|draft:))+\s*/i;

/**
 * GitLab's create-MR REST endpoint (`POST /projects/:id/merge_requests`) has no
 * `draft` parameter; draft status is determined solely by a title prefix
 * (`Draft:`, `[Draft]`, or `(Draft)`). Prepend `Draft: ` when `draft` is true
 * unless the title already starts with a recognized prefix.
 */
export function applyCreateMergeRequestDraftTitle(title: string, draft?: boolean): string {
  if (!draft) {
    return title;
  }

  const trimmedStart = title.trimStart();
  if (trimmedStart.length === 0) {
    return title;
  }

  if (GITLAB_DRAFT_TITLE_PREFIX_RE.test(trimmedStart)) {
    return trimmedStart;
  }

  return `Draft: ${trimmedStart}`;
}

/**
 * GitLab's update-MR REST endpoint (`PUT /projects/:id/merge_requests/:iid`)
 * also has no `draft` parameter; toggling draft status requires adding or
 * removing the title prefix (`Draft:`, `[Draft]`, or `(Draft)`).
 */
export function applyUpdateMergeRequestDraftTitle(title: string, draft?: boolean): string {
  if (draft === undefined) {
    return title;
  }

  if (draft) {
    return applyCreateMergeRequestDraftTitle(title, true);
  }

  if (!GITLAB_DRAFT_TITLE_STRIP_RE.test(title)) {
    return title;
  }

  const stripped = title.replace(GITLAB_DRAFT_TITLE_STRIP_RE, "");
  if (stripped.trim().length === 0) {
    throw new ToolInputError(
      "Cannot clear draft status because removing the draft title prefix leaves an empty title. Provide a non-empty `title` alongside `draft: false`."
    );
  }

  return stripped;
}
