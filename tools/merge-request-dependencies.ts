/**
 * Merge request dependencies (GitLab `blocks` API, Premium/Ultimate on the blocked MR).
 *
 * - get_merge_request `include_dependencies`: `blocked_by` / `blocking` lists.
 * - create_merge_request `blocked_by`, update_merge_request `add_blocked_by`: add blocks.
 * - delete_merge_request_block: remove one. A separate tool so the `modify` permission
 *   mode, which blocks delete tools by name, also blocks unblocking an MR.
 *
 * index.ts owns the request plumbing (the auth-retry fetch, GitLab error handling, and the
 * project allowlist check) and hands it over once with configureMergeRequestDependencyTools().
 */
import type { Response as UndiciResponse } from "undici";
import type { FetchFn } from "../auth-retry.js";
import { getEffectiveApiUrl, getFetchConfig } from "../server/gitlab-request-context.js";
import { redactUrlSecretsInText } from "../utils/redact-url.js";
import { ToolInputError } from "../utils/tool-input-error.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface MergeRequestDependencyToolDeps {
  /** The auth-retry fetch from index.ts, re-read on every call because it is reassigned. */
  getFetch: () => FetchFn;
  handleGitLabError: (response: UndiciResponse) => Promise<void>;
  getEffectiveProjectId: (projectId: string) => string;
}

let deps: MergeRequestDependencyToolDeps | undefined;

export function configureMergeRequestDependencyTools(next: MergeRequestDependencyToolDeps): void {
  deps = next;
}

function requireDeps(): MergeRequestDependencyToolDeps {
  if (!deps) {
    throw new Error(
      "Merge request dependency tools used before configureMergeRequestDependencyTools()"
    );
  }
  return deps;
}

const fetch: FetchFn = (input, init) => requireDeps().getFetch()(input, init);

/** A blocking MR: its IID, and its project when it is not the blocked MR's project. */
export interface MergeRequestRef {
  readonly projectPath?: string;
  readonly iid: string;
}

const SAME_PROJECT_REF = /^!?(\d+)$/;
// `group/project!12`. A path with no `/` is not a full project path, so it is refused.
const CROSS_PROJECT_REF = /^([^\s!:/][^\s!:]*\/[^\s!:]*[^\s!:/])!(\d+)$/;
const MERGE_REQUEST_URL_PATH = /^\/(.+?)\/-\/merge_requests\/(\d+)(?:\/.*)?$/;

/**
 * Parse one blocked-by reference. Only GitLab's own forms are accepted: `12` or `!12`
 * (an IID, never the global id), `group/project!12`, and a merge request URL on the
 * GitLab instance `apiUrl` points at. Branch names and GitHub-style `/pull/N` paths are
 * refused, so nothing is guessed.
 */
export function parseMergeRequestRef(ref: string, apiUrl: string): MergeRequestRef {
  const value = ref.trim();
  const sameProject = SAME_PROJECT_REF.exec(value);
  if (sameProject) {
    return { iid: sameProject[1] };
  }

  if (/^https?:\/\//i.test(value)) {
    return parseMergeRequestUrl(value, apiUrl);
  }

  const crossProject = CROSS_PROJECT_REF.exec(value);
  if (crossProject) {
    return { projectPath: crossProject[1], iid: crossProject[2] };
  }

  throw new ToolInputError(
    `Unrecognized merge request reference "${ref}". Use 12 or !12 (IID in this project), group/project!12, or a merge request URL.`
  );
}

function parseMergeRequestUrl(value: string, apiUrl: string): MergeRequestRef {
  const url = new URL(value);
  const api = new URL(apiUrl);
  if (url.host.toLowerCase() !== api.host.toLowerCase()) {
    throw new ToolInputError(
      `Merge request URL host ${url.host} is not this GitLab instance (${api.host}).`
    );
  }

  // GitLab under a relative URL root (https://host/gitlab/api/v4) serves pages under /gitlab.
  const webRoot = api.pathname.replace(/\/api\/v4\/?$/, "").replace(/\/+$/, "");
  if (webRoot && !url.pathname.startsWith(`${webRoot}/`)) {
    throw new ToolInputError(`Merge request URL ${value} is not under ${webRoot}/ on this GitLab.`);
  }

  const match = MERGE_REQUEST_URL_PATH.exec(url.pathname.slice(webRoot.length));
  if (!match) {
    throw new ToolInputError(
      `Not a merge request URL: ${value}. Expected .../group/project/-/merge_requests/12.`
    );
  }
  return { projectPath: decodeURIComponent(match[1]), iid: match[2] };
}

function mergeRequestPath(projectId: string, mergeRequestIid: string | number): string {
  const effectiveProjectId = requireDeps().getEffectiveProjectId(decodeURIComponent(projectId));
  return `${getEffectiveApiUrl()}/projects/${encodeGitLabPathSegment(
    effectiveProjectId
  )}/merge_requests/${encodeGitLabPathSegment(mergeRequestIid)}`;
}

/** The other MR of a block, trimmed to what a caller needs to name or open it. */
export interface DependencyMergeRequest {
  readonly id?: unknown;
  readonly iid?: unknown;
  readonly project_id?: unknown;
  readonly reference?: unknown;
  readonly title?: unknown;
  readonly state?: unknown;
  readonly web_url?: unknown;
}

/** One block. `merge_request` is null when the caller cannot read the other MR. */
export interface MergeRequestDependency {
  readonly block_id: unknown;
  readonly merge_request: DependencyMergeRequest | null;
}

function toDependency(block: unknown, side: "blocking_merge_request" | "blocked_merge_request") {
  const record = (block ?? {}) as Record<string, unknown>;
  const other = record[side] as Record<string, unknown> | undefined | null;
  const references = other?.references as Record<string, unknown> | undefined;
  return {
    block_id: record.id,
    merge_request: other
      ? {
          id: other.id,
          iid: other.iid,
          project_id: other.project_id,
          reference: references?.full,
          title: other.title,
          state: other.state,
          web_url: other.web_url,
        }
      : null,
  } satisfies MergeRequestDependency;
}

async function listBlocks(
  projectId: string,
  mergeRequestIid: string | number,
  resource: "blocks" | "blockees"
): Promise<unknown[]> {
  const response = await fetch(`${mergeRequestPath(projectId, mergeRequestIid)}/${resource}`, {
    ...getFetchConfig(),
  });
  await requireDeps().handleGitLabError(response);
  const data: unknown = await response.json();
  if (!Array.isArray(data)) {
    throw new Error(`Unexpected GitLab response for ${resource}: not a list`);
  }
  return data;
}

export interface MergeRequestDependencies {
  /** MRs that must merge first, or null when GitLab did not return them. */
  readonly blocked_by: MergeRequestDependency[] | null;
  /** MRs waiting on this one, or null when GitLab did not return them. */
  readonly blocking: MergeRequestDependency[] | null;
  /** Why a list is null: on Free/CE GitLab, or without access, the endpoints fail. */
  readonly dependencies_error?: { blocked_by?: string; blocking?: string };
}

/**
 * Both dependency lists for get_merge_request. A failed lookup leaves that list null with
 * the reason in `dependencies_error`, so the merge request itself is still returned and a
 * failure is never read as "no dependencies".
 */
export async function getMergeRequestDependencies(
  projectId: string,
  mergeRequestIid: string | number
): Promise<MergeRequestDependencies> {
  const [blocks, blockees] = await Promise.allSettled([
    listBlocks(projectId, mergeRequestIid, "blocks"),
    listBlocks(projectId, mergeRequestIid, "blockees"),
  ]);
  const errors: { blocked_by?: string; blocking?: string } = {};
  if (blocks.status === "rejected") errors.blocked_by = errorMessage(blocks.reason);
  if (blockees.status === "rejected") errors.blocking = errorMessage(blockees.reason);
  return {
    blocked_by:
      blocks.status === "fulfilled"
        ? blocks.value.map(block => toDependency(block, "blocking_merge_request"))
        : null,
    blocking:
      blockees.status === "fulfilled"
        ? blockees.value.map(block => toDependency(block, "blocked_merge_request"))
        : null,
    ...(Object.keys(errors).length > 0 ? { dependencies_error: errors } : {}),
  };
}

/** One blocked-by reference that could not be added. */
export interface MergeRequestDependencyError {
  readonly ref: string;
  readonly error: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function postBlock(
  projectId: string,
  mergeRequestIid: string | number,
  body: Record<string, unknown>
): Promise<UndiciResponse> {
  return fetch(`${mergeRequestPath(projectId, mergeRequestIid)}/blocks`, {
    ...getFetchConfig(),
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Look up the global id of an MR, for GitLab versions without `blocking_merge_request_iid`. */
async function getMergeRequestGlobalId(projectId: string, iid: string): Promise<unknown> {
  const response = await fetch(mergeRequestPath(projectId, iid), { ...getFetchConfig() });
  await requireDeps().handleGitLabError(response);
  const data = (await response.json()) as { id?: unknown };
  return data.id;
}

async function addOneBlock(
  projectId: string,
  mergeRequestIid: string | number,
  ref: MergeRequestRef
): Promise<void> {
  // A blocking MR in another project goes through the same allowlist as the blocked one.
  const blockingProjectId = ref.projectPath
    ? requireDeps().getEffectiveProjectId(ref.projectPath)
    : undefined;
  let response = await postBlock(projectId, mergeRequestIid, {
    blocking_merge_request_iid: Number(ref.iid),
    ...(blockingProjectId ? { blocking_project_id: blockingProjectId } : {}),
  });

  // GitLab versions before `blocking_merge_request_iid` require the global id and answer
  // 400 "blocking_merge_request_id is missing"; look the id up and use the legacy form.
  if (
    response.status === 400 &&
    (await response.clone().text()).includes("blocking_merge_request_id")
  ) {
    const globalId = await getMergeRequestGlobalId(blockingProjectId ?? projectId, ref.iid);
    response = await postBlock(projectId, mergeRequestIid, {
      blocking_merge_request_id: globalId,
    });
  }

  // 409: the block already exists, which is the outcome the caller asked for.
  if (response.status === 409) {
    return;
  }
  await requireDeps().handleGitLabError(response);
}

/**
 * Add each blocked-by reference to a merge request. Not atomic: a failure is returned for
 * that reference and the rest still run, so the merge request is never rolled back.
 */
export async function addMergeRequestBlockedBy(
  projectId: string,
  mergeRequestIid: string | number,
  refs: readonly string[]
): Promise<MergeRequestDependencyError[]> {
  const errors: MergeRequestDependencyError[] = [];
  for (const ref of refs) {
    try {
      await addOneBlock(
        projectId,
        mergeRequestIid,
        parseMergeRequestRef(ref, getEffectiveApiUrl())
      );
    } catch (error) {
      // Returned in a normal result, which the central isError redaction does not see.
      errors.push({
        ref: redactUrlSecretsInText(ref),
        error: redactUrlSecretsInText(errorMessage(error)),
      });
    }
  }
  return errors;
}

/** Attach `dependency_errors` only when something failed, so the usual reply is unchanged. */
export function withDependencyErrors<T extends object>(
  result: T,
  errors: readonly MergeRequestDependencyError[]
): T | (T & { dependency_errors: readonly MergeRequestDependencyError[] }) {
  return errors.length > 0 ? { ...result, dependency_errors: errors } : result;
}

export async function deleteMergeRequestBlock(
  projectId: string,
  mergeRequestIid: string | number,
  blockId: string | number
): Promise<void> {
  const response = await fetch(
    `${mergeRequestPath(projectId, mergeRequestIid)}/blocks/${encodeGitLabPathSegment(blockId)}`,
    { ...getFetchConfig(), method: "DELETE" }
  );
  await requireDeps().handleGitLabError(response);
}
