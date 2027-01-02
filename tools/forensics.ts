/**
 * CI/CD Failure Forensics toolset (`forensics`, RFC #1315 / Issue #1317).
 *
 * Strictly read-only opt-in toolset exposing:
 * - `summarize_job_failure`: deterministic ANSI/section strip + RE2JS failure extractors +
 *   secret scrubbing before truncation.
 * - `diagnose_failed_pipeline`: aggregates failed jobs (earliest stage first), diffs against
 *   the last green pipeline (commits, changed files capped at 50, runner changes, variable
 *   key-name diffs only), and overlays flaky-test history.
 * - `get_flaky_tests`: analyzes recent pipeline test reports (plus opt-in
 *   GITLAB_MCP_STATE_DIR history when configured) to classify `known_flaky`,
 *   `new_regression`, and `infra_error`.
 */
import crypto from "node:crypto";
import type { Response as UndiciResponse } from "undici";
import { z } from "zod";
import type { FetchFn } from "../auth-retry.js";
import {
  BASE_HEADERS,
  buildAuthHeaders,
  getEffectiveApiUrl,
  getFetchConfig,
} from "../auth/request-context.js";
import type { ToolCallContext } from "../masking/index.js";
import {
  DiagnoseFailedPipelineSchema,
  GetFlakyTestsSchema,
  GitLabForensicsCompareSummarySchema,
  GitLabPipelineJobSchema,
  GitLabPipelineSchema,
  GitLabPipelineTestReportSchema,
  GitLabPipelineVariableKeySchema,
  SummarizeJobFailureSchema,
  type GitLabPipeline,
  type GitLabPipelineJob,
  type GitLabPipelineTestReport,
} from "../schemas.js";
import { createLocalStateStore } from "../state/store.js";
import {
  classifyFailureReason,
  classifyFlakyHistory,
  getTestHistoryGroupKey,
  FORENSICS_TRACE_HARD_DOWNLOAD_CAP_BYTES,
  FORENSICS_TRACE_MAX_BYTES,
  FORENSICS_TRACE_TAIL_BYTES,
  FORENSICS_UNTRUSTED_TRACE_NOTICE,
  isInfraErrorText,
  readBoundedJobTrace,
  scrubAndMaskForensicsValue,
  summarizeJobLog,
  type ClassifiedTestRecord,
  type FlakyClassificationResult,
  type FlakyTestCategory,
  type ForensicsClassification,
  type ForensicsMaskFn,
  type JobLogSummary,
  type PipelineTestCaseOutcome,
  type PipelineTestObservation,
} from "../utils/forensics-log.js";
import { encodeGitLabPathSegment } from "../utils/url.js";

export interface ForensicsToolDeps {
  /** Shared auth-retry fetch, re-read per call since auth/session-store.ts reassigns it. */
  readonly getFetch: () => FetchFn;
  readonly handleGitLabError: (response: UndiciResponse) => Promise<void>;
  readonly getEffectiveProjectId: (projectId: string) => string;
  readonly getDefaultBranchRef: (projectId: string) => Promise<string>;
  readonly createGitLabApiError: (message: string, response?: UndiciResponse) => Error;
  readonly maskedByHandler: <T extends object>(result: T) => T;
  readonly getLocalStateDir: () => string | undefined;
  readonly warn?: (message: string) => void;
}

let deps: ForensicsToolDeps | undefined;

export function configureForensicsTools(next: ForensicsToolDeps): void {
  deps = next;
}

function requireDeps(): ForensicsToolDeps {
  if (!deps) {
    throw new Error("Forensics tools used before configureForensicsTools()");
  }
  return deps;
}

const fetch: FetchFn = (input, init) => requireDeps().getFetch()(input, init);

const MAX_JOB_PAGES = 5;
const MAX_PIPELINE_PAGES = 5;
const MAX_BASELINE_PIPELINE_PAGES = 10;
const MAX_VARIABLE_PAGES = 5;
const MAX_CHANGED_FILES = 50;
const JOB_FETCH_CONCURRENCY = 3;
const REPORT_FETCH_CONCURRENCY = 4;
const DIAGNOSE_FLAKY_WINDOW_PIPELINES = 10;
const DIAGNOSE_FLAKY_MIN_FLIPS = 2;

const STATE_NAMESPACE = "forensics-flaky";
const MAX_STORED_PIPELINES = 200;
const MAX_STORED_OUTCOMES_PER_PIPELINE = 500;

interface FlakyHistoryStateSnapshot {
  readonly project_id: string;
  readonly ref: string | null;
  readonly observations: readonly PipelineTestObservation[];
}

export interface ForensicsToolCallParams {
  readonly name: string;
  readonly arguments: unknown;
}

export interface ForensicsToolResult {
  readonly content: Array<{ type: "text"; text: string }>;
}

function safeDecodeProjectId(projectId: string): string {
  try {
    return decodeURIComponent(projectId);
  } catch {
    return projectId;
  }
}

function resolveProjectPathSegment(projectId: string): {
  readonly effectiveProjectId: string;
  readonly encodedProjectId: string;
} {
  const effectiveProjectId = requireDeps().getEffectiveProjectId(safeDecodeProjectId(projectId));
  return {
    effectiveProjectId,
    encodedProjectId: encodeGitLabPathSegment(effectiveProjectId),
  };
}

function parseNumericId(value: string | number): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseContentLength(header: string | null): number | undefined {
  if (!header) {
    return undefined;
  }
  const n = Number.parseInt(header, 10);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function buildStateKey(
  apiUrl: string,
  effectiveProjectId: string,
  ref: string | undefined
): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${apiUrl}\0${effectiveProjectId}\0${ref ?? "*"}`)
    .digest("hex")
    .slice(0, 24);
  return `p-${hash}`;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;

  const runWorker = async () => {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) {
        return;
      }
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

// --- GitLab REST Helpers (strictly read-only GET) ---

async function fetchJobMetadata(
  encodedProjectId: string,
  jobId: number,
  signal?: AbortSignal
): Promise<GitLabPipelineJob> {
  const url = `${getEffectiveApiUrl()}/projects/${encodedProjectId}/jobs/${encodeGitLabPathSegment(jobId)}`;
  const response = await fetch(url, { ...getFetchConfig(), signal });
  if (response.status === 404) {
    throw requireDeps().createGitLabApiError(`Job ${jobId} not found`, response);
  }
  await requireDeps().handleGitLabError(response);
  return GitLabPipelineJobSchema.parse(await response.json());
}

async function fetchBoundedJobTrace(encodedProjectId: string, jobId: number, signal?: AbortSignal) {
  const url = `${getEffectiveApiUrl()}/projects/${encodedProjectId}/jobs/${encodeGitLabPathSegment(jobId)}/trace`;
  const response = await fetch(url, {
    ...getFetchConfig(),
    signal,
    headers: {
      ...BASE_HEADERS,
      ...buildAuthHeaders(),
      Accept: "text/plain",
    },
  });
  if (response.status === 404) {
    throw requireDeps().createGitLabApiError(
      `Job trace not found or job ${jobId} has not produced output yet`,
      response
    );
  }
  await requireDeps().handleGitLabError(response);
  const contentLength = parseContentLength(response.headers.get("content-length"));
  return readBoundedJobTrace(response.body, {
    contentLength,
    maxFullBytes: FORENSICS_TRACE_MAX_BYTES,
    tailBytes: FORENSICS_TRACE_TAIL_BYTES,
    hardDownloadCapBytes: FORENSICS_TRACE_HARD_DOWNLOAD_CAP_BYTES,
    signal,
  });
}

async function fetchPipeline(
  encodedProjectId: string,
  pipelineId: number,
  signal?: AbortSignal
): Promise<GitLabPipeline> {
  const url = `${getEffectiveApiUrl()}/projects/${encodedProjectId}/pipelines/${encodeGitLabPathSegment(pipelineId)}`;
  const response = await fetch(url, { ...getFetchConfig(), signal });
  if (response.status === 404) {
    throw requireDeps().createGitLabApiError(`Pipeline ${pipelineId} not found`, response);
  }
  await requireDeps().handleGitLabError(response);
  return GitLabPipelineSchema.parse(await response.json());
}

async function fetchPipelineJobsPaginated(
  encodedProjectId: string,
  pipelineId: number,
  options: { readonly failedOnly?: boolean; readonly signal?: AbortSignal } = {}
): Promise<GitLabPipelineJob[]> {
  const jobs: GitLabPipelineJob[] = [];
  const seenIds = new Set<string>();

  for (let page = 1; page <= MAX_JOB_PAGES; page += 1) {
    const url = new URL(
      `${getEffectiveApiUrl()}/projects/${encodedProjectId}/pipelines/${encodeGitLabPathSegment(pipelineId)}/jobs`
    );
    url.searchParams.set("per_page", "100");
    url.searchParams.set("page", String(page));
    if (options.failedOnly) {
      url.searchParams.append("scope[]", "failed");
    }

    const response = await fetch(url.toString(), { ...getFetchConfig(), signal: options.signal });
    if (response.status === 404) {
      throw requireDeps().createGitLabApiError(`Pipeline ${pipelineId} not found`, response);
    }
    await requireDeps().handleGitLabError(response);
    const batch = z.array(GitLabPipelineJobSchema).parse(await response.json());
    if (batch.length === 0) {
      break;
    }

    let added = 0;
    for (const job of batch) {
      if (!seenIds.has(job.id)) {
        seenIds.add(job.id);
        jobs.push(job);
        added += 1;
      }
    }
    // Duplicate-page guard: stop immediately if a page repeats already-seen IDs.
    if (added === 0 || batch.length < 100) {
      break;
    }
    const nextPage = response.headers.get("x-next-page");
    if (nextPage === "") {
      break;
    }
  }

  return jobs;
}

async function fetchPipelinesPaginated(
  encodedProjectId: string,
  options: {
    readonly ref?: string;
    readonly status?: string;
    readonly limit: number;
    readonly perPage?: number;
    readonly maxPages?: number;
    readonly finishedOnly?: boolean;
    readonly predicate?: (pipeline: GitLabPipeline) => boolean;
    readonly signal?: AbortSignal;
  }
): Promise<GitLabPipeline[]> {
  const collected: GitLabPipeline[] = [];
  const seenIds = new Set<string>();
  const perPage = Math.min(100, Math.max(20, options.perPage ?? options.limit));
  const maxPages = options.maxPages ?? MAX_PIPELINE_PAGES;

  for (let page = 1; page <= maxPages && collected.length < options.limit; page += 1) {
    const url = new URL(`${getEffectiveApiUrl()}/projects/${encodedProjectId}/pipelines`);
    url.searchParams.set("per_page", String(perPage));
    url.searchParams.set("page", String(page));
    url.searchParams.set("order_by", "id");
    url.searchParams.set("sort", "desc");
    if (options.ref) {
      url.searchParams.set("ref", options.ref);
    }
    if (options.status) {
      url.searchParams.set("status", options.status);
    }

    const response = await fetch(url.toString(), { ...getFetchConfig(), signal: options.signal });
    await requireDeps().handleGitLabError(response);
    const batch = z.array(GitLabPipelineSchema).parse(await response.json());
    if (batch.length === 0) {
      break;
    }

    let sawNewId = false;
    for (const pipeline of batch) {
      if (seenIds.has(pipeline.id)) {
        continue;
      }
      seenIds.add(pipeline.id);
      sawNewId = true;
      if (options.finishedOnly && pipeline.status !== "success" && pipeline.status !== "failed") {
        continue;
      }
      if (options.predicate && !options.predicate(pipeline)) {
        continue;
      }
      collected.push(pipeline);
      if (collected.length >= options.limit) {
        break;
      }
    }

    if (!sawNewId) {
      break;
    }
    const nextPage = response.headers.get("x-next-page");
    if (nextPage === "") {
      break;
    }
    if (nextPage === null && batch.length < Math.min(perPage, 20)) {
      break;
    }
  }

  return collected;
}

type VariableKeysFetchResult =
  | { readonly status: "ok"; readonly keys: readonly string[] }
  | { readonly status: "forbidden" | "unavailable"; readonly keys: readonly string[] };

/**
 * Fetches pipeline variable key names ONLY.
 * GitLabPipelineVariableKeySchema strips `value` at parse time so variable values
 * are never retained, persisted, or emitted.
 */
async function fetchPipelineVariableKeys(
  encodedProjectId: string,
  pipelineId: number,
  signal?: AbortSignal
): Promise<VariableKeysFetchResult> {
  const keys = new Set<string>();

  try {
    for (let page = 1; page <= MAX_VARIABLE_PAGES; page += 1) {
      const url = new URL(
        `${getEffectiveApiUrl()}/projects/${encodedProjectId}/pipelines/${encodeGitLabPathSegment(pipelineId)}/variables`
      );
      url.searchParams.set("per_page", "100");
      url.searchParams.set("page", String(page));

      const response = await fetch(url.toString(), { ...getFetchConfig(), signal });
      if (response.status === 403) {
        await response.body?.cancel().catch(() => undefined);
        return { status: "forbidden", keys: [] };
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return { status: "unavailable", keys: [] };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { status: "unavailable", keys: [] };
      }
      const parsed = z.array(GitLabPipelineVariableKeySchema).safeParse(await response.json());
      if (!parsed.success) {
        return { status: "unavailable", keys: [] };
      }
      if (parsed.data.length === 0) {
        break;
      }

      let added = 0;
      for (const item of parsed.data) {
        if (!keys.has(item.key)) {
          keys.add(item.key);
          added += 1;
        }
      }
      if (added === 0 || parsed.data.length < 100) {
        break;
      }
      const nextPage = response.headers.get("x-next-page");
      if (nextPage === "") {
        break;
      }
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return { status: "unavailable", keys: [] };
  }

  return { status: "ok", keys: [...keys].sort() };
}

type PipelineTestReportAvailability = "ok" | "not_found" | "forbidden" | "unavailable";

interface PipelineTestReportFetchResult {
  readonly status: PipelineTestReportAvailability;
  readonly report: GitLabPipelineTestReport | null;
}

async function fetchPipelineTestReport(
  encodedProjectId: string,
  pipelineId: number,
  signal?: AbortSignal
): Promise<PipelineTestReportFetchResult> {
  try {
    const url = `${getEffectiveApiUrl()}/projects/${encodedProjectId}/pipelines/${encodeGitLabPathSegment(pipelineId)}/test_report`;
    const response = await fetch(url, { ...getFetchConfig(), signal });
    if (response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      return { status: "forbidden", report: null };
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return { status: "not_found", report: null };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { status: "unavailable", report: null };
    }
    const parsed = GitLabPipelineTestReportSchema.safeParse(await response.json());
    return parsed.success
      ? { status: "ok", report: parsed.data }
      : { status: "unavailable", report: null };
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    return { status: "unavailable", report: null };
  }
}

// --- Core Forensics Operations ---

interface SummarizedJobPayload extends JobLogSummary {
  readonly untrusted_data_notice: string;
  readonly project_id: string;
  readonly job_id: number;
  readonly job_name: string | null;
  readonly stage: string | null;
  readonly status: string | null;
  readonly failure_reason: string | null;
  readonly web_url: string | null;
  readonly runner: {
    readonly id: string | null;
    readonly description: string | null;
  } | null;
}

function formatRunnerInfo(
  runner: GitLabPipelineJob["runner"],
  maskValue: ForensicsMaskFn | undefined
): { readonly id: string | null; readonly description: string | null } | null {
  if (!runner) {
    return null;
  }
  const id = runner.id ? scrubAndMaskForensicsValue(String(runner.id), maskValue) : null;
  const description = runner.description
    ? scrubAndMaskForensicsValue(runner.description, maskValue)
    : null;
  if (!id && !description) {
    return null;
  }
  return { id, description };
}

async function summarizeJobFailureInternal(
  projectId: string,
  jobId: number,
  maxChars: number,
  contextLines: number,
  context: ToolCallContext,
  knownJob?: GitLabPipelineJob
): Promise<SummarizedJobPayload> {
  const { effectiveProjectId, encodedProjectId } = resolveProjectPathSegment(projectId);
  const [job, trace] = await Promise.all([
    knownJob
      ? Promise.resolve(knownJob)
      : fetchJobMetadata(encodedProjectId, jobId, context.signal),
    fetchBoundedJobTrace(encodedProjectId, jobId, context.signal),
  ]);

  const summary = summarizeJobLog(trace.text, {
    maxChars,
    contextLines,
    failureReason: job.failure_reason,
    originalLogBytes: trace.originalLogBytes,
    analyzedLogBytes: trace.analyzedLogBytes,
    traceTruncated: trace.traceTruncated,
    maskValue: context.maskValue,
  });

  const maskValue = context.maskValue;
  return {
    untrusted_data_notice: FORENSICS_UNTRUSTED_TRACE_NOTICE,
    project_id: scrubAndMaskForensicsValue(effectiveProjectId, maskValue),
    job_id: jobId,
    job_name: job.name ? scrubAndMaskForensicsValue(job.name, maskValue) : null,
    stage: job.stage ? scrubAndMaskForensicsValue(job.stage, maskValue) : null,
    status: job.status ?? null,
    failure_reason: job.failure_reason ?? null,
    web_url: job.web_url ? scrubAndMaskForensicsValue(job.web_url, maskValue) : null,
    runner: formatRunnerInfo(job.runner, maskValue),
    ...summary,
  };
}

/**
 * Orders failed jobs with blocking failures (`allow_failure !== true`) ahead of
 * allowed failures, ordered by earliest stage first (approximated by minimum job ID
 * per stage, then job ID ascending within the stage).
 */
function orderFailedJobsEarliestStageFirst(
  jobs: readonly GitLabPipelineJob[]
): GitLabPipelineJob[] {
  const minIdByStage = new Map<string, number>();
  for (const job of jobs) {
    const id = parseNumericId(job.id);
    const current = minIdByStage.get(job.stage);
    if (current === undefined || id < current) {
      minIdByStage.set(job.stage, id);
    }
  }
  return [...jobs].sort((a, b) => {
    const allowDiff = Number(Boolean(a.allow_failure)) - Number(Boolean(b.allow_failure));
    if (allowDiff !== 0) {
      return allowDiff;
    }
    const stageOrderDiff = (minIdByStage.get(a.stage) ?? 0) - (minIdByStage.get(b.stage) ?? 0);
    if (stageOrderDiff !== 0) {
      return stageOrderDiff;
    }
    return parseNumericId(a.id) - parseNumericId(b.id);
  });
}

function buildTestCaseKey(
  suiteName: string | null,
  classname: string | null,
  name: string
): string {
  return [suiteName, classname, name].filter(Boolean).join("::");
}

function extractTestCaseOutcomes(
  report: GitLabPipelineTestReport,
  maskValue: ForensicsMaskFn | undefined
): PipelineTestCaseOutcome[] {
  const outcomes: PipelineTestCaseOutcome[] = [];
  for (const suite of report.test_suites ?? []) {
    const suiteName = suite.name ? scrubAndMaskForensicsValue(suite.name, maskValue) : null;
    for (const tc of suite.test_cases ?? []) {
      const normalizedStatus = tc.status.toLowerCase();
      let status: "pass" | "fail" | undefined;
      if (normalizedStatus === "success" || normalizedStatus === "passed") {
        status = "pass";
      } else if (normalizedStatus === "failed" || normalizedStatus === "error") {
        status = "fail";
      } else {
        // Skipped or unknown status does not count toward flips.
        continue;
      }

      const name = tc.name ? scrubAndMaskForensicsValue(tc.name, maskValue) : "(unnamed)";
      const classname = tc.classname ? scrubAndMaskForensicsValue(tc.classname, maskValue) : null;
      const file = tc.file ? scrubAndMaskForensicsValue(tc.file, maskValue) : null;
      const key = buildTestCaseKey(suiteName, classname, name);
      // Identity is derived from the unmasked components so tests whose masked display
      // names collide (e.g. parametrized IPs) keep separate histories.
      const testId = buildOpaqueIdentity(
        "tc",
        [suite.name || "", tc.classname || "", tc.name || "(unnamed)"].join("\0")
      );
      const infraError =
        status === "fail" && typeof tc.system_output === "string"
          ? isInfraErrorText(tc.system_output)
          : false;

      outcomes.push({
        key,
        testId,
        name,
        classname,
        suite: suiteName,
        file,
        status,
        infraError,
      });
    }
  }
  return outcomes;
}

/**
 * Applies the per-pipeline storage bound only when persisting flaky history to disk.
 * Prioritizes all failing outcomes and any test key that has ever failed in the window
 * so flaky transitions are preserved ahead of passing-only cases, and marks truncated
 * snapshots explicitly via `outcomesTruncated: true`.
 */
function capObservationsForStorage(
  observations: readonly PipelineTestObservation[],
  maxPerPipeline: number
): PipelineTestObservation[] {
  const everFailedKeys = new Set<string>();
  for (const obs of observations) {
    for (const outcome of obs.outcomes) {
      if (outcome.status === "fail") {
        everFailedKeys.add(getTestHistoryGroupKey(outcome));
      }
    }
  }

  return observations.map(obs => {
    if (obs.outcomes.length <= maxPerPipeline) {
      return obs;
    }
    const priority: PipelineTestCaseOutcome[] = [];
    const passingOnly: PipelineTestCaseOutcome[] = [];
    for (const outcome of obs.outcomes) {
      if (outcome.status === "fail" || everFailedKeys.has(getTestHistoryGroupKey(outcome))) {
        priority.push(outcome);
      } else {
        passingOnly.push(outcome);
      }
    }
    const kept =
      priority.length >= maxPerPipeline
        ? priority.slice(0, maxPerPipeline)
        : [...priority, ...passingOnly.slice(0, maxPerPipeline - priority.length)];
    return {
      ...obs,
      outcomes: kept,
      outcomesTruncated: true,
    };
  });
}

type FlakyReportAvailability = "complete" | "partial" | "forbidden" | "unavailable";

interface FlakyAnalysisBundle {
  readonly classification: FlakyClassificationResult;
  readonly observationsByPipelineId: ReadonlyMap<number, PipelineTestObservation>;
  readonly pipelinesFetchedFromApi: number;
  readonly pipelinesWithTestReports: number;
  readonly forbiddenTestReportsCount: number;
  readonly unavailableTestReportsCount: number;
  readonly reportAvailability: FlakyReportAvailability;
  readonly pipelinesAnalyzed: number;
  readonly stateSource: "api_only" | "api_and_local_state";
  readonly historyTruncated: boolean;
  readonly truncatedPipelinesCount: number;
  readonly stateWarning?: string;
}

const OPAQUE_REF_ID_PATTERN = /^ref_[0-9a-f]{24}$/;
const OPAQUE_SHA_ID_PATTERN = /^sha_[0-9a-f]{24}$/;
const OPAQUE_TEST_ID_PATTERN = /^tc_[0-9a-f]{24}$/;

function buildOpaqueIdentity(kind: "ref" | "sha" | "tc", rawValue: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(`${kind}\0${rawValue}`)
    .digest("hex")
    .slice(0, 24);
  return `${kind}_${hash}`;
}

/** Reads the validated opaque `testId` of each outcome (undefined where absent/invalid). */
function readOutcomeTestIds(outcomes: unknown): Array<string | undefined> {
  if (!Array.isArray(outcomes)) {
    return [];
  }
  return outcomes.map(outcome => {
    const testId =
      outcome && typeof outcome === "object" ? (outcome as Record<string, unknown>).testId : null;
    return typeof testId === "string" && OPAQUE_TEST_ID_PATTERN.test(testId) ? testId : undefined;
  });
}

/**
 * Re-applies saved opaque `testId`s onto masked outcomes by position and drops any
 * `testId` that was not validated before masking, so a masking rule can neither rewrite
 * an identity nor leave a mangled one behind.
 */
function restoreOutcomeTestIds(
  outcomes: unknown,
  testIds: ReadonlyArray<string | undefined>
): unknown {
  if (!Array.isArray(outcomes)) {
    return outcomes;
  }
  const aligned = outcomes.length === testIds.length;
  return outcomes.map((outcome, idx) => {
    if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
      return outcome;
    }
    const { testId: _masked, ...rest } = outcome as Record<string, unknown>;
    const saved = aligned ? testIds[idx] : undefined;
    return saved ? { ...rest, testId: saved } : rest;
  });
}

/**
 * Wraps the active masking callback for local state persistence so display values
 * (`project_id`, `ref`, `sha`, `outcomes`, etc.) are masked by all configured rules
 * while validated internal opaque identities (`refId`, `shaId`, per-outcome `testId`)
 * stay intact even under custom rules that match hex strings (e.g. `[0-9a-f]{24,64}`).
 */
function createForensicsStateMasker(maskValue: ForensicsMaskFn): ForensicsMaskFn {
  return <T>(value: T): T => {
    const savedIdentities: Array<
      { refId?: string; shaId?: string; testIds: Array<string | undefined> } | undefined
    > = [];
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Array.isArray((value as Record<string, unknown>).observations)
    ) {
      for (const obs of (value as Record<string, unknown>).observations as unknown[]) {
        if (obs && typeof obs === "object" && !Array.isArray(obs)) {
          const rec = obs as Record<string, unknown>;
          const refId =
            typeof rec.refId === "string" && OPAQUE_REF_ID_PATTERN.test(rec.refId)
              ? rec.refId
              : undefined;
          const shaId =
            typeof rec.shaId === "string" && OPAQUE_SHA_ID_PATTERN.test(rec.shaId)
              ? rec.shaId
              : undefined;
          savedIdentities.push({ refId, shaId, testIds: readOutcomeTestIds(rec.outcomes) });
        } else {
          savedIdentities.push(undefined);
        }
      }
    }

    const masked = maskValue(value);

    if (
      savedIdentities.length > 0 &&
      masked &&
      typeof masked === "object" &&
      !Array.isArray(masked) &&
      Array.isArray((masked as Record<string, unknown>).observations)
    ) {
      const maskedRec = masked as Record<string, unknown>;
      const maskedObs = maskedRec.observations as unknown[];
      const restoredObs = maskedObs.map((obs, idx) => {
        const saved = savedIdentities[idx];
        if (!saved || !obs || typeof obs !== "object" || Array.isArray(obs)) {
          return obs;
        }
        const maskedObsRec = obs as Record<string, unknown>;
        return {
          ...maskedObsRec,
          ...(saved.refId ? { refId: saved.refId } : {}),
          ...(saved.shaId ? { shaId: saved.shaId } : {}),
          ...(Array.isArray(maskedObsRec.outcomes)
            ? { outcomes: restoreOutcomeTestIds(maskedObsRec.outcomes, saved.testIds) }
            : {}),
        };
      });
      return {
        ...maskedRec,
        observations: restoredObs,
      } as T;
    }

    return masked;
  };
}

function isValidStoredObservation(value: unknown): value is PipelineTestObservation {
  if (!value || typeof value !== "object") {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.pipelineId === "number" &&
    Number.isFinite(candidate.pipelineId) &&
    typeof candidate.sha === "string" &&
    (candidate.shaId === undefined ||
      (typeof candidate.shaId === "string" && OPAQUE_SHA_ID_PATTERN.test(candidate.shaId))) &&
    typeof candidate.ref === "string" &&
    typeof candidate.refId === "string" &&
    OPAQUE_REF_ID_PATTERN.test(candidate.refId) &&
    Array.isArray(candidate.outcomes) &&
    (candidate.outcomesTruncated === undefined || typeof candidate.outcomesTruncated === "boolean")
  );
}

async function analyzeFlakyTestsInternal(
  effectiveProjectId: string,
  encodedProjectId: string,
  ref: string | undefined,
  windowPipelines: number,
  minFlipCount: number,
  context: ToolCallContext,
  extraPipelines: readonly GitLabPipeline[] = []
): Promise<FlakyAnalysisBundle> {
  const apiPipelines = await fetchPipelinesPaginated(encodedProjectId, {
    ref,
    limit: windowPipelines,
    finishedOnly: true,
    signal: context.signal,
  });

  // Merge any extra pipeline (e.g. the target pipeline in diagnose_failed_pipeline)
  const pipelineById = new Map<number, GitLabPipeline>();
  for (const p of [...extraPipelines, ...apiPipelines]) {
    const id = parseNumericId(p.id);
    if (id > 0 && !pipelineById.has(id)) {
      pipelineById.set(id, p);
    }
  }
  const pipelinesToInspect = [...pipelineById.values()];

  const fetchedObservations: PipelineTestObservation[] = [];
  let succeededReportFetches = 0;
  let pipelinesWithTestReports = 0;
  let forbiddenTestReportsCount = 0;
  let unavailableTestReportsCount = 0;

  const reportResults = await mapWithConcurrency(
    pipelinesToInspect,
    REPORT_FETCH_CONCURRENCY,
    async pipeline => {
      const pid = parseNumericId(pipeline.id);
      const { status, report } = await fetchPipelineTestReport(
        encodedProjectId,
        pid,
        context.signal
      );
      return { pipeline, pid, status, report };
    }
  );

  for (const { pipeline, pid, status, report } of reportResults) {
    if (status === "forbidden") {
      forbiddenTestReportsCount += 1;
      continue;
    }
    if (status === "unavailable") {
      unavailableTestReportsCount += 1;
      continue;
    }
    if (status === "ok") {
      succeededReportFetches += 1;
    }
    if (!report) {
      continue;
    }
    const outcomes = extractTestCaseOutcomes(report, context.maskValue);
    if (outcomes.length === 0) {
      continue;
    }
    pipelinesWithTestReports += 1;
    fetchedObservations.push({
      pipelineId: pid,
      sha: scrubAndMaskForensicsValue(pipeline.sha, context.maskValue),
      shaId: buildOpaqueIdentity("sha", pipeline.sha),
      ref: scrubAndMaskForensicsValue(pipeline.ref, context.maskValue),
      refId: buildOpaqueIdentity("ref", pipeline.ref),
      status: pipeline.status,
      createdAt: pipeline.created_at,
      outcomes,
    });
  }

  let reportAvailability: FlakyReportAvailability;
  if (forbiddenTestReportsCount === 0 && unavailableTestReportsCount === 0) {
    reportAvailability = "complete";
  } else if (succeededReportFetches > 0) {
    reportAvailability = "partial";
  } else if (forbiddenTestReportsCount > 0 && unavailableTestReportsCount === 0) {
    reportAvailability = "forbidden";
  } else {
    reportAvailability = "unavailable";
  }

  // Opt-in local state persistence (only when GITLAB_MCP_STATE_DIR is configured,
  // OAUTH_STATELESS_MODE is off, not multi-user remote auth, and test_report access
  // was not denied by GitLab with 403).
  const localStateDir = requireDeps().getLocalStateDir();
  let allObservations = fetchedObservations;
  let stateSource: "api_only" | "api_and_local_state" = "api_only";
  let stateWarning: string | undefined;

  if (localStateDir && forbiddenTestReportsCount > 0) {
    stateWarning =
      "Local state skipped because one or more pipeline test_report requests returned HTTP 403";
  } else if (localStateDir) {
    try {
      const store = createLocalStateStore({
        rootDir: localStateDir,
        maskValue: context.maskValue ? createForensicsStateMasker(context.maskValue) : undefined,
      });
      const stateKey = buildStateKey(getEffectiveApiUrl(), effectiveProjectId, ref);
      const existing = store.readJson<FlakyHistoryStateSnapshot>(STATE_NAMESPACE, stateKey);

      const mergedById = new Map<number, PipelineTestObservation>();
      const storedObservations = Array.isArray(existing?.data?.observations)
        ? existing.data.observations
        : [];
      for (const rawObs of storedObservations) {
        if (!isValidStoredObservation(rawObs)) {
          continue;
        }
        const maskedObs = scrubAndMaskForensicsValue(rawObs, context.maskValue);
        // Recompute each outcome's composite display key from its masked (suite, classname,
        // name) components so storage masking (e.g. built-in IPv6 masking on `::`) cannot
        // split persisted keys from live API keys on reload, carry the validated opaque
        // `testId` over from the stored record so re-masking cannot alter history identity,
        // and discard legacy outcomes lacking a valid `testId` whose original identity cannot
        // be established (never assigning them to a currently visible test).
        const rebuiltOutcomes = (
          restoreOutcomeTestIds(
            maskedObs.outcomes,
            readOutcomeTestIds(rawObs.outcomes)
          ) as PipelineTestCaseOutcome[]
        )
          .filter(o => typeof o.testId === "string" && OPAQUE_TEST_ID_PATTERN.test(o.testId))
          .map(o => ({
            ...o,
            key: buildTestCaseKey(o.suite, o.classname, o.name),
          }));
        if (rebuiltOutcomes.length === 0) {
          continue;
        }
        const obs: PipelineTestObservation = {
          ...maskedObs,
          outcomes: rebuiltOutcomes,
          refId: rawObs.refId,
          ...(rawObs.shaId ? { shaId: rawObs.shaId } : {}),
        };
        mergedById.set(obs.pipelineId, obs);
      }
      for (const obs of fetchedObservations) {
        mergedById.set(obs.pipelineId, obs);
      }

      const merged = [...mergedById.values()]
        .sort((a, b) => a.pipelineId - b.pipelineId)
        .slice(-MAX_STORED_PIPELINES);

      if (fetchedObservations.length > 0) {
        store.writeJson<FlakyHistoryStateSnapshot>(STATE_NAMESPACE, stateKey, {
          project_id: effectiveProjectId,
          ref: ref ?? null,
          observations: capObservationsForStorage(merged, MAX_STORED_OUTCOMES_PER_PIPELINE),
        });
      }

      allObservations = merged;
      stateSource = "api_and_local_state";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stateWarning = scrubAndMaskForensicsValue(
        `Local state unavailable; falling back to API-only analysis (${message})`,
        context.maskValue
      );
      requireDeps().warn?.(stateWarning);
    }
  }

  const classification = classifyFlakyHistory(allObservations, minFlipCount);
  const observationsByPipelineId = new Map<number, PipelineTestObservation>();
  let truncatedPipelinesCount = 0;
  for (const obs of allObservations) {
    observationsByPipelineId.set(obs.pipelineId, obs);
    if (obs.outcomesTruncated) {
      truncatedPipelinesCount += 1;
    }
  }
  return {
    classification,
    observationsByPipelineId,
    pipelinesFetchedFromApi: pipelinesToInspect.length,
    pipelinesWithTestReports,
    forbiddenTestReportsCount,
    unavailableTestReportsCount,
    reportAvailability,
    pipelinesAnalyzed: allObservations.length,
    stateSource,
    historyTruncated: truncatedPipelinesCount > 0,
    truncatedPipelinesCount,
    ...(stateWarning ? { stateWarning } : {}),
  };
}

interface BaselineDiffPayload {
  readonly baseline_source: "same_ref" | "default_branch" | "none";
  readonly baseline_pipeline: {
    readonly id: number;
    readonly sha: string;
    readonly ref: string;
    readonly web_url: string;
    readonly created_at: string;
  } | null;
  readonly commit_count: number | null;
  readonly changed_files: readonly string[];
  readonly changed_files_total: number;
  readonly changed_files_truncated: boolean;
  readonly compare_error?: string;
  readonly runner_changes: ReadonlyArray<{
    readonly job_name: string;
    readonly baseline_runner: {
      readonly id: string | null;
      readonly description: string | null;
    } | null;
    readonly current_runner: {
      readonly id: string | null;
      readonly description: string | null;
    } | null;
  }>;
  readonly variable_key_diff: {
    readonly status: "ok" | "forbidden" | "unavailable";
    readonly added_keys: readonly string[];
    readonly removed_keys: readonly string[];
    readonly unchanged_key_count: number;
  };
}

async function computeLastGreenBaselineDiff(
  effectiveProjectId: string,
  encodedProjectId: string,
  currentPipeline: GitLabPipeline,
  failedJobs: readonly GitLabPipelineJob[],
  context: ToolCallContext
): Promise<BaselineDiffPayload> {
  const currentId = parseNumericId(currentPipeline.id);
  const currentCreatedMs = Date.parse(currentPipeline.created_at);
  const maskValue = context.maskValue;

  const isPriorPipeline = (p: GitLabPipeline): boolean => {
    const pid = parseNumericId(p.id);
    if (pid <= 0 || pid === currentId) {
      return false;
    }
    const pCreatedMs = Date.parse(p.created_at);
    if (Number.isFinite(currentCreatedMs) && Number.isFinite(pCreatedMs)) {
      if (pCreatedMs !== currentCreatedMs) {
        return pCreatedMs < currentCreatedMs;
      }
    }
    return pid < currentId;
  };

  let baselineSource: "same_ref" | "default_branch" | "none" = "none";
  let baseline: GitLabPipeline | undefined;

  const sameRefGreens = await fetchPipelinesPaginated(encodedProjectId, {
    ref: currentPipeline.ref,
    status: "success",
    limit: 1,
    perPage: 100,
    maxPages: MAX_BASELINE_PIPELINE_PAGES,
    predicate: isPriorPipeline,
    signal: context.signal,
  });
  baseline = sameRefGreens[0];
  if (baseline) {
    baselineSource = "same_ref";
  } else {
    try {
      const defaultBranch = await requireDeps().getDefaultBranchRef(effectiveProjectId);
      if (context.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (defaultBranch && defaultBranch !== currentPipeline.ref) {
        const defaultGreens = await fetchPipelinesPaginated(encodedProjectId, {
          ref: defaultBranch,
          status: "success",
          limit: 1,
          perPage: 100,
          maxPages: MAX_BASELINE_PIPELINE_PAGES,
          predicate: isPriorPipeline,
          signal: context.signal,
        });
        baseline = defaultGreens[0];
        if (baseline) {
          baselineSource = "default_branch";
        }
      }
    } catch (error) {
      if (context.signal?.aborted) {
        throw error;
      }
      // If default branch lookup fails, keep baselineSource = "none" cleanly.
    }
  }

  if (!baseline) {
    return {
      baseline_source: "none",
      baseline_pipeline: null,
      commit_count: null,
      changed_files: [],
      changed_files_total: 0,
      changed_files_truncated: false,
      runner_changes: [],
      variable_key_diff: {
        status: "unavailable",
        added_keys: [],
        removed_keys: [],
        unchanged_key_count: 0,
      },
    };
  }

  const baselineId = parseNumericId(baseline.id);

  const [compareResult, baselineJobs, currentVarKeys, baselineVarKeys] = await Promise.all([
    (async () => {
      try {
        const url = new URL(
          `${getEffectiveApiUrl()}/projects/${encodedProjectId}/repository/compare`
        );
        url.searchParams.set("from", baseline.sha);
        url.searchParams.set("to", currentPipeline.sha);
        const response = await fetch(url.toString(), {
          ...getFetchConfig(),
          signal: context.signal,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return {
            commitCount: null,
            changedFiles: [] as string[],
            totalChangedFiles: 0,
            error: `Compare returned HTTP ${response.status}`,
          };
        }
        const parsed = GitLabForensicsCompareSummarySchema.parse(await response.json());
        const fileSet = new Set<string>();
        for (const diff of parsed.diffs) {
          const filePath = diff.new_path || diff.old_path;
          if (filePath) {
            fileSet.add(scrubAndMaskForensicsValue(filePath, maskValue));
          }
        }
        const allFiles = [...fileSet];
        return {
          commitCount: parsed.commits.length,
          changedFiles: allFiles.slice(0, MAX_CHANGED_FILES),
          totalChangedFiles: allFiles.length,
          error: undefined,
        };
      } catch (error) {
        if (context.signal?.aborted) {
          throw error;
        }
        return {
          commitCount: null,
          changedFiles: [] as string[],
          totalChangedFiles: 0,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })(),
    fetchPipelineJobsPaginated(encodedProjectId, baselineId, { signal: context.signal }).catch(
      error => {
        if (context.signal?.aborted) {
          throw error;
        }
        return [] as GitLabPipelineJob[];
      }
    ),
    fetchPipelineVariableKeys(encodedProjectId, currentId, context.signal),
    fetchPipelineVariableKeys(encodedProjectId, baselineId, context.signal),
  ]);

  // Runner changes by job name
  const baselineJobByName = new Map<string, GitLabPipelineJob>();
  for (const job of baselineJobs) {
    baselineJobByName.set(job.name, job);
  }
  const runnerChanges: Array<{
    readonly job_name: string;
    readonly baseline_runner: {
      readonly id: string | null;
      readonly description: string | null;
    } | null;
    readonly current_runner: {
      readonly id: string | null;
      readonly description: string | null;
    } | null;
  }> = [];

  for (const job of failedJobs) {
    const baseJob = baselineJobByName.get(job.name);
    if (!baseJob) {
      continue;
    }
    const baseRunnerKey = `${baseJob.runner?.id ?? ""}|${baseJob.runner?.description ?? ""}`;
    const currRunnerKey = `${job.runner?.id ?? ""}|${job.runner?.description ?? ""}`;
    if (baseRunnerKey !== currRunnerKey && (baseRunnerKey !== "|" || currRunnerKey !== "|")) {
      runnerChanges.push({
        job_name: scrubAndMaskForensicsValue(job.name, maskValue),
        baseline_runner: formatRunnerInfo(baseJob.runner, maskValue),
        current_runner: formatRunnerInfo(job.runner, maskValue),
      });
    }
  }

  // Pipeline variable key-name diffs ONLY
  let variableKeyDiff: BaselineDiffPayload["variable_key_diff"];
  if (currentVarKeys.status === "ok" && baselineVarKeys.status === "ok") {
    const currSet = new Set(currentVarKeys.keys);
    const baseSet = new Set(baselineVarKeys.keys);
    const addedKeys = currentVarKeys.keys
      .filter(k => !baseSet.has(k))
      .map(k => scrubAndMaskForensicsValue(k, maskValue));
    const removedKeys = baselineVarKeys.keys
      .filter(k => !currSet.has(k))
      .map(k => scrubAndMaskForensicsValue(k, maskValue));
    const unchangedCount = currentVarKeys.keys.filter(k => baseSet.has(k)).length;
    variableKeyDiff = {
      status: "ok",
      added_keys: addedKeys,
      removed_keys: removedKeys,
      unchanged_key_count: unchangedCount,
    };
  } else {
    const status =
      currentVarKeys.status === "forbidden" || baselineVarKeys.status === "forbidden"
        ? "forbidden"
        : "unavailable";
    variableKeyDiff = {
      status,
      added_keys: [],
      removed_keys: [],
      unchanged_key_count: 0,
    };
  }

  return {
    baseline_source: baselineSource,
    baseline_pipeline: {
      id: baselineId,
      sha: scrubAndMaskForensicsValue(baseline.sha, maskValue),
      ref: scrubAndMaskForensicsValue(baseline.ref, maskValue),
      web_url: scrubAndMaskForensicsValue(baseline.web_url, maskValue),
      created_at: baseline.created_at,
    },
    commit_count: compareResult.commitCount,
    changed_files: compareResult.changedFiles,
    changed_files_total: compareResult.totalChangedFiles,
    changed_files_truncated: compareResult.totalChangedFiles > MAX_CHANGED_FILES,
    ...(compareResult.error
      ? { compare_error: scrubAndMaskForensicsValue(compareResult.error, maskValue) }
      : {}),
    runner_changes: runnerChanges,
    variable_key_diff: variableKeyDiff,
  };
}

interface TestIdentityCandidate {
  readonly key: string;
  readonly name: string;
  readonly classname: string | null;
  readonly file: string | null;
  readonly groupKey?: string;
}

function normalizeHistoryDedupeKey(groupKey: string): string {
  return OPAQUE_TEST_ID_PATTERN.test(groupKey) ? groupKey : groupKey.toLowerCase();
}

interface ParsedLogTestIdentity {
  readonly full: string;
  readonly leaf: string;
  readonly dottedScope: string | null;
  readonly fileScope: string | null;
  readonly tailWithoutFirst: string | null;
  readonly separator: "::" | " > " | "." | null;
}

function isLikelyFilePathSegment(segment: string): boolean {
  return (
    segment.includes("/") ||
    segment.includes("\\") ||
    /\.(?:py|tsx?|jsx?|mjs|cjs|java|kt|go|rb|php|cs|rs|cpp|cc|c)$/i.test(segment)
  );
}

function normalizeModulePath(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\.(?:py|tsx?|jsx?|mjs|cjs|java|kt|go)$/, "")
    .replace(/\s+[>›]\s+/g, ".")
    .replaceAll("/", ".");
}

function stripTrailingCallParens(value: string): string {
  return value.endsWith("()") ? value.slice(0, -2) : value;
}

function parseLogTestIdentity(rawTestName: string): ParsedLogTestIdentity {
  // Normalize Jest's ` › ` separator to ` > ` for matching only (never alters stored test_name),
  // and restore MaskingEngine's IPv6 `[IP address]` replacement of `::` between non-space chars.
  let normalized = rawTestName
    .trim()
    .toLowerCase()
    .replace(/\s+›\s+/g, " > ")
    .replace(/([^\s])\[ip address\]([^\s])/gi, "$1::$2");

  // Strip Maven line suffix such as `com.example.OrderTest.createsInvoice:44`
  const colonIdx = normalized.lastIndexOf(":");
  if (
    colonIdx > 0 &&
    normalized.charCodeAt(colonIdx - 1) !== 58 &&
    /^\d+$/.test(normalized.slice(colonIdx + 1))
  ) {
    normalized = normalized.slice(0, colonIdx);
  }

  if (normalized.includes("::")) {
    const parts = normalized.split("::").filter(Boolean);
    const leaf = stripTrailingCallParens(parts[parts.length - 1] ?? normalized);
    const scopeParts = parts.slice(0, -1);
    const firstIsFile = scopeParts.length > 0 && isLikelyFilePathSegment(scopeParts[0]);
    return {
      full: normalized,
      leaf,
      dottedScope: scopeParts.length > 0 ? scopeParts.map(normalizeModulePath).join(".") : null,
      fileScope: firstIsFile ? normalizeModulePath(scopeParts[0]) : null,
      tailWithoutFirst: parts.length > 2 ? parts.slice(1).join("::") : null,
      separator: "::",
    };
  }

  if (normalized.includes(" > ")) {
    const parts = normalized
      .split(" > ")
      .map(p => p.trim())
      .filter(Boolean);
    const leaf = stripTrailingCallParens(parts[parts.length - 1] ?? normalized);
    const scopeParts = parts.slice(0, -1);
    const firstIsFile = scopeParts.length > 0 && isLikelyFilePathSegment(scopeParts[0]);
    return {
      full: normalized,
      leaf,
      dottedScope: scopeParts.length > 0 ? scopeParts.map(normalizeModulePath).join(".") : null,
      fileScope: firstIsFile ? normalizeModulePath(scopeParts[0]) : null,
      tailWithoutFirst: firstIsFile && parts.length > 2 ? parts.slice(1).join(" > ") : null,
      separator: " > ",
    };
  }

  if (!normalized.includes(" ") && !normalized.includes("/") && normalized.includes(".")) {
    const lastDot = normalized.lastIndexOf(".");
    const scope = normalized.slice(0, lastDot);
    const leaf = stripTrailingCallParens(normalized.slice(lastDot + 1));
    return {
      full: normalized,
      leaf,
      dottedScope: normalizeModulePath(scope),
      fileScope: null,
      tailWithoutFirst: null,
      separator: ".",
    };
  }

  return {
    full: normalized,
    leaf: stripTrailingCallParens(normalized),
    dottedScope: null,
    fileScope: null,
    tailWithoutFirst: null,
    separator: null,
  };
}

function scopesCompatible(logScope: string, candidateScope: string): boolean {
  if (logScope === candidateScope) {
    return true;
  }
  return candidateScope.endsWith(`.${logScope}`) || logScope.endsWith(`.${candidateScope}`);
}

function matchTestIdentities<T extends TestIdentityCandidate>(
  testName: string,
  candidates: readonly T[],
  excludeWeakFallbackKeys?: ReadonlySet<string>
): T[] {
  const trimmed = testName.trim();
  if (!trimmed || candidates.length === 0) {
    return [];
  }
  const logId = parseLogTestIdentity(trimmed);
  const strongMatches: T[] = [];
  const fileOnlyMatches: T[] = [];
  const weakMatches: T[] = [];

  for (const candidate of candidates) {
    const rawKeyLower = candidate.key.toLowerCase();
    const excludeKey = candidate.groupKey ?? rawKeyLower;
    const keyLower = rawKeyLower.replace(/\s+›\s+/g, " > ");
    const recName = stripTrailingCallParens(
      candidate.name
        .trim()
        .toLowerCase()
        .replace(/\s+›\s+/g, " > ")
    );
    const recClass = candidate.classname ? normalizeModulePath(candidate.classname) : null;
    const recFile = candidate.file ? normalizeModulePath(candidate.file) : null;

    if (keyLower === logId.full) {
      if (!logId.fileScope || !recFile || scopesCompatible(logId.fileScope, recFile)) {
        strongMatches.push(candidate);
        continue;
      }
    }

    // Only treat suffix/name-only equality as an exact match when the log entry itself
    // carries scope or the report record is also unscoped. Otherwise fall through to
    // weakFallback so a scoped test in the same job can claim its own scoped record first.
    if (logId.dottedScope !== null || (!recClass && !recFile)) {
      if (
        keyLower.endsWith(`::${logId.full}`) ||
        recName === logId.full ||
        (logId.full.includes(" > ") && recName === logId.full.replaceAll(" > ", " "))
      ) {
        if (!logId.fileScope || !recFile || scopesCompatible(logId.fileScope, recFile)) {
          strongMatches.push(candidate);
          continue;
        }
      }
    }

    if (
      logId.tailWithoutFirst &&
      (recName === logId.tailWithoutFirst ||
        (logId.tailWithoutFirst.includes(" > ") &&
          recName === logId.tailWithoutFirst.replaceAll(" > ", " ")))
    ) {
      if (
        !logId.fileScope ||
        (recClass && scopesCompatible(logId.fileScope, recClass)) ||
        (recFile && scopesCompatible(logId.fileScope, recFile))
      ) {
        strongMatches.push(candidate);
        continue;
      }
    }

    if (recName === logId.leaf) {
      if (logId.dottedScope) {
        if (recClass) {
          // Record has class/module metadata: prefer full-scope compatibility first.
          if (
            scopesCompatible(logId.dottedScope, recClass) &&
            (!logId.fileScope || !recFile || scopesCompatible(logId.fileScope, recFile))
          ) {
            strongMatches.push(candidate);
            continue;
          }
          // Allow file-level `classname` metadata (e.g. Vitest/Jest JUnit reports where
          // `classname` is the test file path rather than a describe/class chain) while
          // continuing to reject conflicting class metadata such as `TestOld` vs `TestNew`.
          const isFileLevelClassname = Boolean(
            candidate.classname &&
            logId.fileScope &&
            scopesCompatible(logId.fileScope, recClass) &&
            (!recFile || scopesCompatible(logId.fileScope, recFile)) &&
            (isLikelyFilePathSegment(candidate.classname) ||
              (recFile !== null && recClass === recFile && logId.separator === " > "))
          );
          if (isFileLevelClassname) {
            fileOnlyMatches.push(candidate);
          }
          continue;
        }
        // Apply file-only matching only when the record lacks class metadata to compare.
        if (recFile && logId.fileScope && scopesCompatible(logId.fileScope, recFile)) {
          fileOnlyMatches.push(candidate);
          continue;
        }
        // Only fall back to bare leaf name when the report record has no scope metadata.
        if (!recFile && !excludeWeakFallbackKeys?.has(excludeKey)) {
          weakMatches.push(candidate);
        }
      } else if (!excludeWeakFallbackKeys?.has(excludeKey)) {
        weakMatches.push(candidate);
      }
    }
  }

  if (strongMatches.length > 0) {
    return strongMatches;
  }
  if (fileOnlyMatches.length > 0) {
    return fileOnlyMatches;
  }
  return weakMatches;
}

function isInfraClassification(c: ForensicsClassification): boolean {
  return c === "oom" || c === "timeout" || c === "runner_error";
}

function isIndependentRegressionClassification(c: ForensicsClassification): boolean {
  return c === "build_error" || c === "docker_error" || c === "script_error";
}

interface JobRootCauseInput {
  readonly classification: ForensicsClassification;
  readonly attributed: boolean;
}

function deriveOverallRootCause(
  jobEntries: readonly JobRootCauseInput[],
  flakyMatches: readonly { readonly classification: FlakyTestCategory }[]
): "infra_error" | "known_flaky" | "new_regression" | "mixed" | "unknown" {
  const categories = new Set<FlakyTestCategory>();
  let hasUnexplainedUnknown = false;
  for (const job of jobEntries) {
    if (isInfraClassification(job.classification)) {
      categories.add("infra_error");
    } else if (
      isIndependentRegressionClassification(job.classification) ||
      (job.classification === "test_failure" && !job.attributed)
    ) {
      categories.add("new_regression");
    } else if (job.classification === "unknown" && !job.attributed) {
      hasUnexplainedUnknown = true;
    }
  }
  for (const m of flakyMatches) {
    categories.add(m.classification);
  }
  if (categories.size === 0) {
    if (jobEntries.some(job => job.classification !== "unknown")) {
      return "new_regression";
    }
    return "unknown";
  }
  if (hasUnexplainedUnknown && !categories.has("new_regression")) {
    return "mixed";
  }
  if (categories.size === 1) {
    return [...categories][0];
  }
  return "mixed";
}

async function diagnoseFailedPipelineInternal(
  projectId: string,
  pipelineId: number,
  options: {
    readonly maxFailedJobs: number;
    readonly compareWithLastGreen: boolean;
    readonly includeFlakyHistory: boolean;
    readonly maxCharsPerJob: number;
  },
  context: ToolCallContext
) {
  const { effectiveProjectId, encodedProjectId } = resolveProjectPathSegment(projectId);
  const maskValue = context.maskValue;

  const [pipeline, failedJobs] = await Promise.all([
    fetchPipeline(encodedProjectId, pipelineId, context.signal),
    fetchPipelineJobsPaginated(encodedProjectId, pipelineId, {
      failedOnly: true,
      signal: context.signal,
    }),
  ]);

  const orderedFailedJobs = orderFailedJobsEarliestStageFirst(failedJobs);
  const selectedJobs = orderedFailedJobs.slice(0, options.maxFailedJobs);

  type JobSummaryEntry =
    | (SummarizedJobPayload & { readonly allow_failure: boolean })
    | {
        readonly job_id: number;
        readonly job_name: string | null;
        readonly stage: string | null;
        readonly status: string | null;
        readonly allow_failure: boolean;
        readonly failure_reason: string | null;
        readonly classification: ForensicsClassification;
        readonly error: string;
      };

  type FlakyHistoryFetchOutcome =
    | { readonly status: "disabled" }
    | { readonly status: "ok"; readonly bundle: FlakyAnalysisBundle }
    | { readonly status: "unavailable"; readonly error: string };

  const [jobSummaries, baselineDiff, flakyHistory] = await Promise.all([
    mapWithConcurrency<GitLabPipelineJob, JobSummaryEntry>(
      selectedJobs,
      JOB_FETCH_CONCURRENCY,
      async job => {
        const jobId = parseNumericId(job.id);
        try {
          const summary = await summarizeJobFailureInternal(
            projectId,
            jobId,
            options.maxCharsPerJob,
            5,
            context,
            job
          );
          return {
            ...summary,
            allow_failure: Boolean(job.allow_failure),
          };
        } catch (error) {
          if (context.signal?.aborted) {
            throw error;
          }
          const message = error instanceof Error ? error.message : String(error);
          return {
            job_id: jobId,
            job_name: job.name ? scrubAndMaskForensicsValue(job.name, maskValue) : null,
            stage: job.stage ? scrubAndMaskForensicsValue(job.stage, maskValue) : null,
            status: job.status ?? null,
            allow_failure: Boolean(job.allow_failure),
            failure_reason: job.failure_reason ?? null,
            classification: classifyFailureReason(job.failure_reason),
            error: scrubAndMaskForensicsValue(message, maskValue),
          };
        }
      }
    ),
    options.compareWithLastGreen
      ? computeLastGreenBaselineDiff(
          effectiveProjectId,
          encodedProjectId,
          pipeline,
          selectedJobs,
          context
        )
      : Promise.resolve(null),
    options.includeFlakyHistory
      ? analyzeFlakyTestsInternal(
          effectiveProjectId,
          encodedProjectId,
          pipeline.ref,
          DIAGNOSE_FLAKY_WINDOW_PIPELINES,
          DIAGNOSE_FLAKY_MIN_FLIPS,
          context,
          [pipeline]
        ).then<FlakyHistoryFetchOutcome, FlakyHistoryFetchOutcome>(
          bundle => ({ status: "ok", bundle }),
          error => {
            if (context.signal?.aborted) {
              throw error;
            }
            const message = error instanceof Error ? error.message : String(error);
            return {
              status: "unavailable",
              error: scrubAndMaskForensicsValue(message, maskValue),
            };
          }
        )
      : Promise.resolve<FlakyHistoryFetchOutcome>({ status: "disabled" }),
  ]);

  const flakyBundle = flakyHistory.status === "ok" ? flakyHistory.bundle : null;

  // Overlay flaky test classifications onto failed jobs and current pipeline test report
  const classifiedFailures: Array<{
    readonly test_name: string;
    readonly classification: FlakyTestCategory;
    readonly flip_count: number;
    readonly total_runs: number;
    readonly source: "test_report" | "job_log";
  }> = [];
  const seenHistoryGroups = new Set<string>();
  const seenLogIdentities = new Set<string>();
  const targetFailingSuites = new Set<string>();
  const targetOutcomeCandidates: Array<
    TestIdentityCandidate & { readonly groupKey: string; readonly outcome: PipelineTestCaseOutcome }
  > = [];

  if (flakyBundle) {
    // 1. Matches from the target pipeline's own test report (works even if newer pipelines ran since)
    const targetObs = flakyBundle.observationsByPipelineId.get(pipelineId);
    if (targetObs) {
      for (const outcome of targetObs.outcomes) {
        if (outcome.status !== "fail") {
          continue;
        }
        // Deduplicate by opaque identity when available so distinct tests whose masked
        // display keys collide are each reported; legacy outcomes fall back to the key.
        const rawGroupKey = getTestHistoryGroupKey(outcome);
        const dedupeKey = normalizeHistoryDedupeKey(rawGroupKey);
        if (seenHistoryGroups.has(dedupeKey)) {
          continue;
        }
        seenHistoryGroups.add(dedupeKey);
        if (outcome.suite) {
          targetFailingSuites.add(outcome.suite.trim().toLowerCase());
        }
        targetOutcomeCandidates.push({
          key: outcome.key,
          name: outcome.name,
          classname: outcome.classname,
          file: outcome.file,
          groupKey: dedupeKey,
          outcome,
        });
        const rec = flakyBundle.classification.by_key.get(rawGroupKey);
        if (rec) {
          classifiedFailures.push({
            test_name: rec.test_key,
            classification: rec.classification,
            flip_count: rec.flip_count,
            total_runs: rec.total_runs,
            source: "test_report",
          });
        } else {
          classifiedFailures.push({
            test_name: outcome.key,
            classification: outcome.infraError ? "infra_error" : "new_regression",
            flip_count: 0,
            total_runs: 1,
            source: "test_report",
          });
        }
      }
    }

    // Include every distinct opaque test identity observed in the analyzed window (not only
    // classified records) so a masked display name shared between a flaky test and an
    // always-passing or regressing test is detected as ambiguous rather than picking the first.
    interface HistoryIdentityCandidate extends TestIdentityCandidate {
      readonly groupKey: string;
      readonly record: ClassifiedTestRecord | undefined;
    }
    const historyCandidateByGroup = new Map<string, HistoryIdentityCandidate>();
    for (const obs of flakyBundle.observationsByPipelineId.values()) {
      for (const outcome of obs.outcomes) {
        const rawGroupKey = getTestHistoryGroupKey(outcome);
        const dedupeKey = normalizeHistoryDedupeKey(rawGroupKey);
        if (!historyCandidateByGroup.has(dedupeKey)) {
          const record = flakyBundle.classification.by_key.get(rawGroupKey);
          historyCandidateByGroup.set(dedupeKey, {
            key: record?.test_key ?? outcome.key,
            name: record?.name ?? outcome.name,
            classname: record?.classname ?? outcome.classname,
            file: record?.file ?? outcome.file,
            groupKey: dedupeKey,
            record,
          });
        }
      }
    }
    for (const [rawGroupKey, record] of flakyBundle.classification.by_key.entries()) {
      const dedupeKey = normalizeHistoryDedupeKey(rawGroupKey);
      if (!historyCandidateByGroup.has(dedupeKey)) {
        historyCandidateByGroup.set(dedupeKey, {
          key: record.test_key,
          name: record.name,
          classname: record.classname,
          file: record.file,
          groupKey: dedupeKey,
          record,
        });
      }
    }
    const historyCandidates = [...historyCandidateByGroup.values()];

    // 2. Cross-reference failed test names extracted from job logs. Match scoped entries
    //    before unscoped entries so distinct top-level and nested tests sharing a leaf name
    //    (e.g. `● charges card` and `● Checkout › charges card`) are both preserved while
    //    still deduplicating by opaque history identity (never by masked display key).
    const claimedByScopedLogKeys = new Set<string>();
    for (const jobSummary of jobSummaries) {
      if (!("failed_tests" in jobSummary)) {
        continue;
      }
      const parsedLogTests = jobSummary.failed_tests.map(testName => ({
        testName,
        parsed: parseLogTestIdentity(testName),
      }));
      const orderedLogTests = [
        ...parsedLogTests.filter(item => item.parsed.dottedScope !== null),
        ...parsedLogTests.filter(item => item.parsed.dottedScope === null),
      ];
      for (const { testName, parsed } of orderedLogTests) {
        const logKey = parsed.full;
        if (seenLogIdentities.has(logKey)) {
          continue;
        }
        const excludeKeys = parsed.dottedScope === null ? claimedByScopedLogKeys : undefined;
        // Already covered by the target pipeline's own test report?
        const targetMatches = matchTestIdentities(testName, targetOutcomeCandidates, excludeKeys);
        if (targetMatches.length > 0) {
          seenLogIdentities.add(logKey);
          if (parsed.dottedScope !== null) {
            for (const tm of targetMatches) {
              claimedByScopedLogKeys.add(tm.groupKey);
            }
          }
          continue;
        }
        const historyMatches = matchTestIdentities(testName, historyCandidates, excludeKeys);
        if (historyMatches.length > 0) {
          const effectiveCategories = new Set<FlakyTestCategory>(
            historyMatches.map(m => m.record?.classification ?? "new_regression")
          );
          if (historyMatches.length === 1 && historyMatches[0].record) {
            const matchedCandidate = historyMatches[0];
            const matchedRecord = matchedCandidate.record!;
            const matchedGroupKey = matchedCandidate.groupKey;
            seenLogIdentities.add(logKey);
            if (parsed.dottedScope !== null) {
              claimedByScopedLogKeys.add(matchedGroupKey);
            }
            if (seenHistoryGroups.has(matchedGroupKey)) {
              continue;
            }
            seenHistoryGroups.add(matchedGroupKey);
            classifiedFailures.push({
              test_name: testName,
              classification: matchedRecord.classification,
              flip_count: matchedRecord.flip_count,
              total_runs: matchedRecord.total_runs,
              source: "job_log",
            });
            continue;
          }
          if (
            historyMatches.length > 1 &&
            effectiveCategories.size === 1 &&
            historyMatches.every(m => m.record !== undefined)
          ) {
            const agreedCategory = [...effectiveCategories][0];
            seenLogIdentities.add(logKey);
            if (parsed.dottedScope !== null) {
              for (const m of historyMatches) {
                claimedByScopedLogKeys.add(m.groupKey);
              }
            }
            const unseenMatches = historyMatches.filter(m => !seenHistoryGroups.has(m.groupKey));
            if (unseenMatches.length === 0) {
              continue;
            }
            const conservative = unseenMatches.reduce((best, cur) =>
              cur.record!.flip_count < best.record!.flip_count ||
              (cur.record!.flip_count === best.record!.flip_count &&
                cur.record!.total_runs < best.record!.total_runs) ||
              (cur.record!.flip_count === best.record!.flip_count &&
                cur.record!.total_runs === best.record!.total_runs &&
                cur.groupKey < best.groupKey)
                ? cur
                : best
            );
            seenHistoryGroups.add(conservative.groupKey);
            classifiedFailures.push({
              test_name: testName,
              classification: agreedCategory,
              flip_count: conservative.record!.flip_count,
              total_runs: conservative.record!.total_runs,
              source: "job_log",
            });
            continue;
          }
          // Multiple opaque identities conflicted after masking (or the sole match only
          // passed previously): fall back conservatively to `new_regression`.
          if (parsed.dottedScope !== null) {
            for (const m of historyMatches) {
              claimedByScopedLogKeys.add(m.groupKey);
            }
          }
        }
        if (!isInfraClassification(jobSummary.classification)) {
          seenLogIdentities.add(logKey);
          classifiedFailures.push({
            test_name: testName,
            classification: "new_regression",
            flip_count: 0,
            total_runs: 1,
            source: "job_log",
          });
        }
      }
    }
  }

  // Attribute each non-infra, non-independent failed job individually so an unexplained
  // `test_failure` job (e.g. Go package failure with no extracted test name) is never
  // masked by another job's `known_flaky` match.
  const attributableJobCount = jobSummaries.filter(
    j =>
      !isInfraClassification(j.classification) &&
      !isIndependentRegressionClassification(j.classification)
  ).length;
  const jobRootCauseEntries: JobRootCauseInput[] = jobSummaries.map(job => {
    if (!flakyBundle) {
      return { classification: job.classification, attributed: false };
    }
    const hasExtractedTests = "failed_tests" in job && job.failed_tests.length > 0;
    const jobNameLower = job.job_name?.trim().toLowerCase();
    const matchedTargetSuite = Boolean(jobNameLower && targetFailingSuites.has(jobNameLower));
    const soleJobCoveredByTargetReport =
      attributableJobCount === 1 && targetOutcomeCandidates.length > 0;
    return {
      classification: job.classification,
      attributed: hasExtractedTests || matchedTargetSuite || soleJobCoveredByTargetReport,
    };
  });

  const likelyCategory = deriveOverallRootCause(jobRootCauseEntries, classifiedFailures);

  const flakyContextPayload =
    flakyHistory.status === "disabled"
      ? null
      : flakyHistory.status === "unavailable"
        ? {
            status: "unavailable" as const,
            error: flakyHistory.error,
            state_source: "api_only" as const,
            history_truncated: false,
            pipelines_analyzed: 0,
            pipelines_with_test_reports: 0,
            forbidden_test_reports_count: 0,
            unavailable_test_reports_count: 0,
            classified_failures: [],
            classified_failures_total: 0,
            classified_failures_truncated: false,
            known_flaky_count: 0,
          }
        : {
            status: flakyHistory.bundle.reportAvailability,
            state_source: flakyHistory.bundle.stateSource,
            history_truncated: flakyHistory.bundle.historyTruncated,
            ...(flakyHistory.bundle.truncatedPipelinesCount > 0
              ? { truncated_pipelines_count: flakyHistory.bundle.truncatedPipelinesCount }
              : {}),
            pipelines_analyzed: flakyHistory.bundle.pipelinesAnalyzed,
            pipelines_with_test_reports: flakyHistory.bundle.pipelinesWithTestReports,
            forbidden_test_reports_count: flakyHistory.bundle.forbiddenTestReportsCount,
            unavailable_test_reports_count: flakyHistory.bundle.unavailableTestReportsCount,
            classified_failures: classifiedFailures.slice(0, 50),
            classified_failures_total: classifiedFailures.length,
            classified_failures_truncated: classifiedFailures.length > 50,
            known_flaky_count: flakyHistory.bundle.classification.total_flaky_tests,
            ...(flakyHistory.bundle.stateWarning
              ? { state_warning: flakyHistory.bundle.stateWarning }
              : {}),
          };

  return {
    untrusted_data_notice: FORENSICS_UNTRUSTED_TRACE_NOTICE,
    project_id: scrubAndMaskForensicsValue(effectiveProjectId, maskValue),
    pipeline: {
      id: pipelineId,
      sha: scrubAndMaskForensicsValue(pipeline.sha, maskValue),
      ref: scrubAndMaskForensicsValue(pipeline.ref, maskValue),
      status: pipeline.status,
      source: pipeline.source ? scrubAndMaskForensicsValue(pipeline.source, maskValue) : null,
      web_url: scrubAndMaskForensicsValue(pipeline.web_url, maskValue),
      created_at: pipeline.created_at,
      updated_at: pipeline.updated_at,
    },
    likely_category: likelyCategory,
    total_failed_jobs: orderedFailedJobs.length,
    summarized_failed_jobs: jobSummaries.length,
    failed_jobs: jobSummaries,
    baseline_diff: baselineDiff,
    flaky_context: flakyContextPayload,
  };
}

async function getFlakyTestsInternal(
  projectId: string,
  ref: string | undefined,
  windowPipelines: number,
  minFlipCount: number,
  context: ToolCallContext
) {
  const { effectiveProjectId, encodedProjectId } = resolveProjectPathSegment(projectId);
  const normalizedRef = ref?.trim() || undefined;
  const maskValue = context.maskValue;

  const bundle = await analyzeFlakyTestsInternal(
    effectiveProjectId,
    encodedProjectId,
    normalizedRef,
    windowPipelines,
    minFlipCount,
    context
  );

  return {
    project_id: scrubAndMaskForensicsValue(effectiveProjectId, maskValue),
    ref: normalizedRef ? scrubAndMaskForensicsValue(normalizedRef, maskValue) : null,
    summary: {
      window_pipelines_requested: windowPipelines,
      min_flip_count: minFlipCount,
      pipelines_fetched_from_api: bundle.pipelinesFetchedFromApi,
      pipelines_with_test_reports: bundle.pipelinesWithTestReports,
      forbidden_test_reports_count: bundle.forbiddenTestReportsCount,
      unavailable_test_reports_count: bundle.unavailableTestReportsCount,
      report_availability: bundle.reportAvailability,
      pipelines_analyzed: bundle.pipelinesAnalyzed,
      total_unique_tests: bundle.classification.total_unique_tests,
      known_flaky_count: bundle.classification.total_flaky_tests,
      new_regression_count: bundle.classification.total_new_regressions,
      infra_error_count: bundle.classification.total_infra_errors,
      flaky_tests_truncated: bundle.classification.flaky_tests_truncated,
      new_regressions_truncated: bundle.classification.new_regressions_truncated,
      infra_errors_truncated: bundle.classification.infra_errors_truncated,
      state_source: bundle.stateSource,
      history_truncated: bundle.historyTruncated,
      ...(bundle.truncatedPipelinesCount > 0
        ? { truncated_pipelines_count: bundle.truncatedPipelinesCount }
        : {}),
      ...(bundle.stateWarning ? { state_warning: bundle.stateWarning } : {}),
    },
    flaky_tests: bundle.classification.flaky_tests,
    new_regressions: bundle.classification.new_regressions,
    infra_errors: bundle.classification.infra_errors,
  };
}

function finalizeForensicsResult(payload: unknown, context: ToolCallContext): ForensicsToolResult {
  const result: ForensicsToolResult = {
    content: [{ type: "text", text: JSON.stringify(payload) }],
  };
  return context.maskValue ? requireDeps().maskedByHandler(result) : result;
}

export async function handleForensicsToolCall(
  params: ForensicsToolCallParams,
  context: ToolCallContext = { maskValue: undefined }
): Promise<ForensicsToolResult> {
  switch (params.name) {
    case "summarize_job_failure": {
      const args = SummarizeJobFailureSchema.parse(params.arguments);
      const payload = await summarizeJobFailureInternal(
        args.project_id,
        args.job_id,
        args.max_chars,
        args.context_lines,
        context
      );
      return finalizeForensicsResult(payload, context);
    }

    case "diagnose_failed_pipeline": {
      const args = DiagnoseFailedPipelineSchema.parse(params.arguments);
      const payload = await diagnoseFailedPipelineInternal(
        args.project_id,
        args.pipeline_id,
        {
          maxFailedJobs: args.max_failed_jobs,
          compareWithLastGreen: args.compare_with_last_green,
          includeFlakyHistory: args.include_flaky_history,
          maxCharsPerJob: args.max_chars_per_job,
        },
        context
      );
      return finalizeForensicsResult(payload, context);
    }

    case "get_flaky_tests": {
      const args = GetFlakyTestsSchema.parse(params.arguments);
      const payload = await getFlakyTestsInternal(
        args.project_id,
        args.ref,
        args.window_pipelines,
        args.min_flip_count,
        context
      );
      return finalizeForensicsResult(payload, context);
    }

    default:
      throw new Error(`Unknown forensics tool: ${params.name}`);
  }
}
