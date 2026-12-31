import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { encodeGitLabPath, encodeGitLabPathSegment } from "../utils/url.js";

const readSource = (relativePath: string): string =>
  readFileSync(new URL(relativePath, import.meta.url), "utf8");

const indexSource = readSource("../index.ts");
const pathBuildingSources = [
  indexSource,
  readSource("../tools/milestones.ts"),
  readSource("../tools/tags.ts"),
  readSource("../tools/variables.ts"),
  readSource("../tools/webhooks.ts"),
  readSource("../tools/snippets.ts"),
  readSource("../tools/todos.ts"),
  readSource("../tools/dependency-proxy.ts"),
  readSource("../tools/releases.ts"),
  readSource("../tools/search.ts"),
  readSource("../tools/vulnerabilities.ts"),
  readSource("../tools/orbit.ts"),
  readSource("../tools/forensics.ts"),
  readSource("../tools/branches.ts"),
  readSource("../tools/ci.ts"),
  readSource("../tools/commits.ts"),
  readSource("../tools/deployments.ts"),
  readSource("../tools/environments.ts"),
  readSource("../tools/issue-links.ts"),
  readSource("../tools/pipeline-triggers.ts"),
  readSource("../tools/runners.ts"),
  readSource("../tools/users.ts"),
  readSource("../tools/emoji-reactions.ts"),
  readSource("../tools/projects.ts"),
  readSource("../tools/repository-files.ts"),
  readSource("../tools/issues.ts"),
  readSource("../tools/namespaces.ts"),
  readSource("../tools/iterations.ts"),
  readSource("../tools/pipeline-schedules.ts"),
  readSource("../tools/draft-notes.ts"),
  readSource("../tools/work-items.ts"),
  readSource("../tools/pipelines.ts"),
  readSource("../tools/gitlab-request.ts"),
  readSource("../tools/merge-requests.ts"),
  readSource("../tools/merge-request-diffs.ts"),
  readSource("../tools/discussions.ts"),
  readSource("../tools/attachments.ts"),
  readSource("../tools/health-check.ts"),
  readSource("../tools/raw-api.ts"),
  readSource("../tools/configure-tools.ts"),
  readSource("../tools/dispatch.ts"),
];

const rawPathSegmentPatterns = [
  "/issues/${issueIid}",
  "/merge_requests/${mergeRequestIid}",
  "/discussions/${discussionId}",
  "/notes/${noteId}",
  "/links/${issueLinkId}",
  "/draft_notes/${draftNoteId}",
  "/versions/${versionId}",
  "/groups/${groupId}",
  "/jobs/${jobId}",
  "/pipelines/${pipelineId}",
  "/milestones/${milestoneId}",
  "/merge_requests/${merge_request_iid}/draft_notes/${draft_note_id}",
  "/uploads/${secret}/${filename}",
  "/downloads/${directAssetPath}",
  "/${entity}/${entityIid}",
  "/pipeline_schedules/${pipelineScheduleId}",
  "/variables/${key}",
  "/runners/${runnerId}",
  "/commits/${sha}",
  "/statuses/${sha}",
  "/repository/branches/${branchName}",
  "/repository/branches/${args.branch_name}",
  "/protected_branches/${branchName}",
  "/protected_branches/${args.branch_name}",
  "/users/${userId}",
  "/users/${args.user_id}",
  "/award_emoji/${awardId}",
  "/award_emoji/${opts.awardId}",
  "/projects/${effectiveProjectId}",
  "/groups/${options.group_id}",
  "/repository/files/${filePath}",
  "/repository/blobs/${blobSha}",
];

test("GitLab URL path IDs are encoded before interpolation", () => {
  for (const pattern of rawPathSegmentPatterns) {
    assert.equal(
      pathBuildingSources.some(source => source.includes(pattern)),
      false,
      `${pattern} must use encodeGitLabPathSegment`
    );
  }
});

/**
 * encodeURIComponent() does not validate what it encodes: "../../user" becomes
 * "..%2F..%2Fuser", which a server that decodes the separator turns back into a
 * traversal. Every value that lands in a URL path goes through
 * encodeGitLabPathSegment()/encodeGitLabPath() instead; plain encoding stays only
 * for query-string values, where a "/" is data and not a path separator.
 */
const queryStringEncoders = [
  "?source_branch=${encodeURIComponent(branchName)}",
  "?access_token=${encodeURIComponent(token)}",
];

const serverSources = [
  ["index.ts", "../index.ts"],
  ["tools/milestones.ts", "../tools/milestones.ts"],
  ["tools/tags.ts", "../tools/tags.ts"],
  ["tools/variables.ts", "../tools/variables.ts"],
  ["tools/webhooks.ts", "../tools/webhooks.ts"],
  ["tools/snippets.ts", "../tools/snippets.ts"],
  ["tools/todos.ts", "../tools/todos.ts"],
  ["tools/dependency-proxy.ts", "../tools/dependency-proxy.ts"],
  ["tools/releases.ts", "../tools/releases.ts"],
  ["tools/search.ts", "../tools/search.ts"],
  ["tools/vulnerabilities.ts", "../tools/vulnerabilities.ts"],
  ["tools/orbit.ts", "../tools/orbit.ts"],
  ["tools/branches.ts", "../tools/branches.ts"],
  ["tools/ci.ts", "../tools/ci.ts"],
  ["tools/commits.ts", "../tools/commits.ts"],
  ["tools/deployments.ts", "../tools/deployments.ts"],
  ["tools/environments.ts", "../tools/environments.ts"],
  ["tools/issue-links.ts", "../tools/issue-links.ts"],
  ["tools/pipeline-triggers.ts", "../tools/pipeline-triggers.ts"],
  ["tools/runners.ts", "../tools/runners.ts"],
  ["tools/users.ts", "../tools/users.ts"],
  ["tools/emoji-reactions.ts", "../tools/emoji-reactions.ts"],
  ["tools/projects.ts", "../tools/projects.ts"],
  ["tools/repository-files.ts", "../tools/repository-files.ts"],
  ["tools/issues.ts", "../tools/issues.ts"],
  ["tools/namespaces.ts", "../tools/namespaces.ts"],
  ["tools/iterations.ts", "../tools/iterations.ts"],
  ["tools/pipeline-schedules.ts", "../tools/pipeline-schedules.ts"],
  ["tools/draft-notes.ts", "../tools/draft-notes.ts"],
  ["tools/work-items.ts", "../tools/work-items.ts"],
  ["tools/pipelines.ts", "../tools/pipelines.ts"],
  ["tools/gitlab-request.ts", "../tools/gitlab-request.ts"],
  ["tools/merge-requests.ts", "../tools/merge-requests.ts"],
  ["tools/merge-request-diffs.ts", "../tools/merge-request-diffs.ts"],
  ["tools/discussions.ts", "../tools/discussions.ts"],
  ["tools/attachments.ts", "../tools/attachments.ts"],
  ["tools/health-check.ts", "../tools/health-check.ts"],
  ["tools/raw-api.ts", "../tools/raw-api.ts"],
  ["tools/configure-tools.ts", "../tools/configure-tools.ts"],
  ["tools/dispatch.ts", "../tools/dispatch.ts"],
  ["tools/download-url.ts", "../tools/download-url.ts"],
  ["downloads/proxy.ts", "../downloads/proxy.ts"],
  ["oauth-proxy.ts", "../oauth-proxy.ts"],
] as const;

for (const [name, relativePath] of serverSources) {
  test(`${name} validates values before they reach a URL path`, () => {
    for (const line of readSource(relativePath).split("\n")) {
      if (!line.includes("encodeURIComponent(")) continue;
      assert.ok(
        queryStringEncoders.some(allowed => line.includes(allowed)),
        `${name} encodes a URL value without validating it: ${line.trim()}`
      );
    }
  });
}

test("plain encoding of a project path would leave the traversal visible", () => {
  // The payload this guard exists for: the old encoder emits the separators, so a
  // server that decodes them routes the request to /api/v4/user.
  const payload = "../../user";
  const legacy = `https://gitlab.com/api/v4/projects/${encodeURIComponent(payload)}`;
  assert.equal(new URL(legacy).pathname, "/api/v4/projects/..%2F..%2Fuser");
});

test("the validated encoder keeps an ordinary project path inside one segment", () => {
  const url = new URL(
    `https://gitlab.com/api/v4/projects/${encodeGitLabPathSegment("group/project")}/issues/${encodeGitLabPathSegment("1")}/notes`
  );

  assert.equal(url.pathname, "/api/v4/projects/group%2Fproject/issues/1/notes");
});

test("path traversal payloads are rejected instead of encoded into one segment", () => {
  // GHSA-7c3w-fxgh-frc7 / #587: an unencoded job_id with ../ escaped to /api/v4/user
  for (const payload of [
    "../../../user",
    "1/../../../../admin/ci/variables",
    "..%2F..%2Fuser",
    "..%252F..%252Fuser",
    "/etc/passwd",
  ]) {
    assert.throws(
      () => encodeGitLabPathSegment(payload),
      /Cannot use value as a GitLab URL path segment/,
      payload
    );
  }
});

test("a slash-separated path cannot start outside its route prefix", () => {
  assert.throws(() => encodeGitLabPath("/etc/passwd"), /Cannot use value as a GitLab URL path/);
  assert.throws(
    () => encodeGitLabPath("1/../../../../admin/ci/variables"),
    /Cannot use value as a GitLab URL path segment/
  );
});

test("a broken escape next to a valid one is rejected, not passed through", () => {
  // A guard cannot inspect a value it fails to decode: "%2E%2E%2F%ZZ" still holds a
  // real escape that may hide a separator, so it must not be forwarded unvalidated.
  assert.throws(
    () => encodeGitLabPathSegment("%2E%2E%2F%ZZ"),
    /Cannot use value as a GitLab URL path segment/
  );
});

test("the artifact path goes through the shared multi-segment validator", () => {
  // getJobArtifactFile() was the last call site that split the path itself. The
  // hand-rolled version kept empty segments, so "a//b" reached the URL as an extra
  // separator instead of being rejected like every other call site.
  const pipelinesSource = readSource("../tools/pipelines.ts");
  assert.ok(
    pipelinesSource.includes("const encodedArtifactPath = encodeGitLabPath(artifactPath);"),
    "artifact paths must go through encodeGitLabPath"
  );
  assert.equal(
    pipelinesSource.includes(".map(segment => encodeGitLabPathSegment(segment))"),
    false,
    "artifact paths must not be split into segments by hand"
  );
  assert.equal(
    indexSource.includes(".map(segment => encodeGitLabPathSegment(segment))"),
    false,
    "artifact paths must not be split into segments by hand"
  );
});

test("a percent sign that starts no escape stays a literal character", () => {
  // "bad%zz/path" cannot be decoded either, but it holds no escape at all, so the
  // guard sees the entire value and the percent sign is encoded as data. Rejecting
  // it would break every file or branch name containing "%".
  assert.equal(encodeGitLabPathSegment("bad%zz/path"), "bad%25zz%2Fpath");
});
