const GITLAB_DRAFT_TITLE_PREFIX_RE = /^(?:\[draft\]|\(draft\)|draft:)/i;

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
