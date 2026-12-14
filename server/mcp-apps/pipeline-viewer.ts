import { SERVER_VERSION } from "../version.js";

/** Official MCP Apps (SEP-1865) HTML resource MIME type. */
export const MCP_APP_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app" as const;

/** Legacy tool metadata key populated alongside `_meta.ui.resourceUri` for host compatibility. */
export const MCP_APP_RESOURCE_URI_META_KEY = "ui/resourceUri" as const;

/** MCP Apps wire protocol version negotiated during `ui/initialize`. */
export const MCP_APP_PROTOCOL_VERSION = "2026-01-26" as const;

export const PIPELINE_VIEWER_RESOURCE_URI = "ui://gitlab-mcp/pipeline-viewer" as const;

const TOOL_UI_RESOURCE_URIS: Readonly<Record<string, string>> = {
  get_pipeline: PIPELINE_VIEWER_RESOURCE_URI,
};

export interface McpAppResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: typeof MCP_APP_RESOURCE_MIME_TYPE;
  readonly _meta: {
    readonly ui: {
      readonly csp: Record<string, never>;
    };
  };
}

export const PIPELINE_VIEWER_RESOURCE: McpAppResourceDescriptor = {
  uri: PIPELINE_VIEWER_RESOURCE_URI,
  name: "pipeline-viewer",
  description: "Interactive GitLab pipeline status and job stage viewer (MCP App).",
  mimeType: MCP_APP_RESOURCE_MIME_TYPE,
  _meta: {
    ui: {
      csp: {},
    },
  },
};

export function getMcpAppResourceUriForTool(toolName: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(TOOL_UI_RESOURCE_URIS, toolName)
    ? TOOL_UI_RESOURCE_URIS[toolName]
    : undefined;
}

/**
 * Self-contained HTML view for `get_pipeline`.
 * Speaks the MCP Apps 2026-01-26 JSON-RPC 2.0 postMessage protocol with zero
 * external network or runtime dependencies, and renders all GitLab fields via
 * DOM textContent (never innerHTML).
 */
export function renderPipelineViewerHtml(): string {
  const safeVersion = JSON.stringify(SERVER_VERSION);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>GitLab Pipeline Viewer</title>
<style>
  :root {
    --bg: var(--color-background-primary, #ffffff);
    --bg-sub: var(--color-background-secondary, #f6f8fa);
    --text: var(--color-text-primary, #1f2328);
    --text-muted: var(--color-text-secondary, #59636e);
    --border: var(--color-border-primary, #d0d7de);
    --ok-bg: var(--color-background-success, #dafbe1);
    --ok-fg: var(--color-text-success, #116329);
    --err-bg: var(--color-background-danger, #ffebe9);
    --err-fg: var(--color-text-danger, #cf222e);
    --warn-bg: var(--color-background-warning, #fff8c5);
    --warn-fg: var(--color-text-warning, #9a6700);
    --info-bg: var(--color-background-info, #ddf4ff);
    --info-fg: var(--color-text-info, #0969da);
    --radius: var(--border-radius-md, 8px);
    --font-sans: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    --font-mono: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }
  [data-theme="dark"] {
    --bg: var(--color-background-primary, #0d1117);
    --bg-sub: var(--color-background-secondary, #161b22);
    --text: var(--color-text-primary, #e6edf3);
    --text-muted: var(--color-text-secondary, #8b949e);
    --border: var(--color-border-primary, #30363d);
    --ok-bg: var(--color-background-success, #12261e);
    --ok-fg: var(--color-text-success, #3fb950);
    --err-bg: var(--color-background-danger, #2d1417);
    --err-fg: var(--color-text-danger, #f85149);
    --warn-bg: var(--color-background-warning, #2b2109);
    --warn-fg: var(--color-text-warning, #d29922);
    --info-bg: var(--color-background-info, #122136);
    --info-fg: var(--color-text-info, #58a6ff);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 12px;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-sans);
    font-size: 13px;
    line-height: 1.45;
  }
  .card {
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--bg);
    overflow: hidden;
  }
  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: var(--bg-sub);
    border-bottom: 1px solid var(--border);
  }
  .title-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .title { font-weight: 600; font-size: 14px; }
  .mono { font-family: var(--font-mono); font-size: 12px; }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    background: var(--bg-sub);
    border: 1px solid var(--border);
  }
  .badge-success { background: var(--ok-bg); color: var(--ok-fg); border-color: transparent; }
  .badge-failed { background: var(--err-bg); color: var(--err-fg); border-color: transparent; }
  .badge-running, .badge-pending { background: var(--info-bg); color: var(--info-fg); border-color: transparent; }
  .badge-canceled, .badge-skipped, .badge-manual { background: var(--warn-bg); color: var(--warn-fg); border-color: transparent; }
  .actions { display: flex; gap: 6px; flex-wrap: wrap; }
  button {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 12px;
    font-family: inherit;
    cursor: pointer;
  }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 8px 12px;
    padding: 10px 12px;
  }
  .meta-label { font-size: 11px; color: var(--text-muted); }
  .meta-value { font-weight: 500; word-break: break-all; }
  .notice {
    padding: 8px 12px;
    border-top: 1px solid var(--border);
    font-size: 12px;
    color: var(--text-muted);
  }
  .notice-error { background: var(--err-bg); color: var(--err-fg); }
  .jobs-section { border-top: 1px solid var(--border); padding: 10px 12px; }
  .jobs-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
    font-size: 12px;
    color: var(--text-muted);
  }
  .stage-group { margin-bottom: 10px; }
  .stage-group:last-child { margin-bottom: 0; }
  .stage-title {
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    color: var(--text-muted);
    margin-bottom: 6px;
  }
  .job-list { display: flex; flex-direction: column; gap: 6px; }
  .job-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg-sub);
  }
  .job-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .job-name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .job-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; color: var(--text-muted); font-size: 12px; }
  .hidden { display: none; }
</style>
</head>
<body>
<div class="card" id="root">
  <div class="header">
    <div class="title-group">
      <span class="title" id="pipeline-title">GitLab Pipeline</span>
      <span class="badge" id="pipeline-status">loading</span>
    </div>
    <div class="actions">
      <button type="button" id="btn-refresh" disabled>Refresh</button>
      <button type="button" id="btn-jobs" disabled>Load Jobs</button>
      <button type="button" id="btn-open" class="hidden">Open in GitLab</button>
    </div>
  </div>
  <div class="meta-grid" id="meta-grid"></div>
  <div class="notice hidden" id="notice"></div>
  <div class="jobs-section hidden" id="jobs-section"></div>
</div>
<script>
(() => {
  const PROTOCOL_VERSION = ${JSON.stringify(MCP_APP_PROTOCOL_VERSION)};
  const APP_VERSION = ${safeVersion};
  const JOBS_PER_PAGE = 20;
  const PIPELINE_JMESPATH =
    "{id: id, project_id: project_id, status: status, ref: ref, sha: sha, source: source, duration: duration, created_at: created_at, updated_at: updated_at, web_url: web_url, user: {username: user.username}}";
  const JOBS_JMESPATH =
    "[*].{id: id, name: name, stage: stage, status: status, duration: duration, failure_reason: failure_reason, web_url: web_url}";
  const pending = new Map();
  let nextId = 1;
  let toolArgs = null;
  let currentPipeline = null;
  let refreshing = false;
  let loadingJobs = false;
  let loadedJobs = [];
  let jobsPage = 0;
  let hasMoreJobs = false;
  let compactFallbackAttempted = false;

  const titleEl = document.getElementById("pipeline-title");
  const statusEl = document.getElementById("pipeline-status");
  const metaGridEl = document.getElementById("meta-grid");
  const noticeEl = document.getElementById("notice");
  const jobsSectionEl = document.getElementById("jobs-section");
  const refreshBtn = document.getElementById("btn-refresh");
  const jobsBtn = document.getElementById("btn-jobs");
  const openBtn = document.getElementById("btn-open");

  function postRpc(payload) {
    window.parent.postMessage(payload, "*");
  }

  function sendRequest(method, params) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      postRpc({ jsonrpc: "2.0", id, method, params });
    });
  }

  function sendNotification(method, params) {
    postRpc({ jsonrpc: "2.0", method, params });
  }

  function isSafeHttpUrl(value) {
    if (typeof value !== "string") return false;
    try {
      const parsed = new URL(value);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }

  function badgeClass(status) {
    const s = String(status || "").toLowerCase();
    if (s === "success") return "badge badge-success";
    if (s === "failed") return "badge badge-failed";
    if (s === "running" || s === "pending" || s === "preparing" || s === "created") {
      return "badge badge-running";
    }
    if (s === "canceled" || s === "skipped" || s === "manual") {
      return "badge badge-canceled";
    }
    return "badge";
  }

  function formatDuration(seconds) {
    if (typeof seconds !== "number" || !Number.isFinite(seconds)) return "-";
    if (seconds < 60) return Math.round(seconds) + "s";
    const mins = Math.floor(seconds / 60);
    const rem = Math.round(seconds % 60);
    return mins + "m " + rem + "s";
  }

  function showNotice(message, isError) {
    if (!message) {
      noticeEl.textContent = "";
      noticeEl.className = "notice hidden";
      return;
    }
    noticeEl.textContent = message;
    noticeEl.className = isError ? "notice notice-error" : "notice";
  }

  function clearChildren(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function addMetaItem(label, value, isMono) {
    const item = document.createElement("div");
    const l = document.createElement("div");
    l.className = "meta-label";
    l.textContent = label;
    const v = document.createElement("div");
    v.className = isMono ? "meta-value mono" : "meta-value";
    v.textContent = value == null || value === "" ? "-" : String(value);
    item.appendChild(l);
    item.appendChild(v);
    metaGridEl.appendChild(item);
  }

  function parseToolResultJson(result) {
    if (!result || !Array.isArray(result.content)) return null;
    const textBlock = result.content.find((b) => b && b.type === "text" && typeof b.text === "string");
    if (!textBlock) return null;
    try {
      return JSON.parse(textBlock.text);
    } catch {
      return { _rawText: textBlock.text };
    }
  }

  function isCompactEnvelope(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value) && value.compact === true);
  }

  function updateActionButtons() {
    const hasArgs = Boolean(toolArgs && toolArgs.project_id != null && toolArgs.pipeline_id != null);
    refreshBtn.disabled = !hasArgs || refreshing;
    jobsBtn.disabled = !hasArgs || loadingJobs;
    if (currentPipeline && isSafeHttpUrl(currentPipeline.web_url)) {
      openBtn.classList.remove("hidden");
    } else {
      openBtn.classList.add("hidden");
    }
  }

  function renderPipeline(pipeline) {
    currentPipeline = pipeline;
    const idLabel = pipeline && pipeline.id != null ? "#" + pipeline.id : "";
    titleEl.textContent = idLabel ? "Pipeline " + idLabel : "GitLab Pipeline";
    const status = pipeline && pipeline.status ? String(pipeline.status) : "unknown";
    statusEl.textContent = status;
    statusEl.className = badgeClass(status);

    clearChildren(metaGridEl);
    if (pipeline && typeof pipeline === "object") {
      addMetaItem("Ref", pipeline.ref, true);
      addMetaItem("SHA", typeof pipeline.sha === "string" ? pipeline.sha.slice(0, 12) : "-", true);
      addMetaItem("Source", pipeline.source, false);
      addMetaItem("Duration", formatDuration(pipeline.duration), false);
      addMetaItem("Created", pipeline.created_at, true);
      addMetaItem("Updated", pipeline.updated_at, true);
      if (pipeline.user && pipeline.user.username) {
        addMetaItem("Triggered by", "@" + pipeline.user.username, false);
      }
      if (toolArgs == null && pipeline.project_id != null && pipeline.id != null) {
        toolArgs = { project_id: String(pipeline.project_id), pipeline_id: pipeline.id };
      }
    }
    updateActionButtons();
    notifySize();
  }

  function renderJobs(jobs) {
    clearChildren(jobsSectionEl);
    if (!Array.isArray(jobs) || jobs.length === 0) {
      jobsSectionEl.classList.add("hidden");
      showNotice("No jobs returned for this pipeline.", false);
      notifySize();
      return;
    }

    const byStage = new Map();
    for (const job of jobs) {
      const stage = job && job.stage ? String(job.stage) : "default";
      if (!byStage.has(stage)) byStage.set(stage, []);
      byStage.get(stage).push(job);
    }

    for (const [stage, stageJobs] of byStage.entries()) {
      const group = document.createElement("div");
      group.className = "stage-group";
      const header = document.createElement("div");
      header.className = "stage-title";
      header.textContent = stage + " (" + stageJobs.length + ")";
      group.appendChild(header);

      const list = document.createElement("div");
      list.className = "job-list";
      for (const job of stageJobs) {
        const row = document.createElement("div");
        row.className = "job-row";

        const left = document.createElement("div");
        left.className = "job-left";
        const badge = document.createElement("span");
        badge.className = badgeClass(job && job.status);
        badge.textContent = job && job.status ? String(job.status) : "unknown";
        const name = document.createElement("span");
        name.className = "job-name";
        name.textContent = job && job.name ? String(job.name) : "unnamed";
        left.appendChild(badge);
        left.appendChild(name);

        const right = document.createElement("div");
        right.className = "job-right";
        const dur = document.createElement("span");
        dur.textContent = formatDuration(job && job.duration);
        right.appendChild(dur);
        if (job && job.failure_reason) {
          const reason = document.createElement("span");
          reason.className = "mono";
          reason.textContent = String(job.failure_reason);
          right.appendChild(reason);
        }
        if (job && isSafeHttpUrl(job.web_url)) {
          const linkBtn = document.createElement("button");
          linkBtn.type = "button";
          linkBtn.textContent = "Open";
          linkBtn.addEventListener("click", () => {
            sendRequest("ui/open-link", { url: job.web_url }).catch(() => {});
          });
          right.appendChild(linkBtn);
        }

        row.appendChild(left);
        row.appendChild(right);
        list.appendChild(row);
      }
      group.appendChild(list);
      jobsSectionEl.appendChild(group);
    }

    const footer = document.createElement("div");
    footer.className = "jobs-footer";
    const summary = document.createElement("span");
    summary.textContent = hasMoreJobs
      ? "Showing first " + jobs.length + " jobs (more pages may be available)."
      : "Showing all " + jobs.length + " jobs.";
    footer.appendChild(summary);
    if (hasMoreJobs) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.id = "btn-load-more-jobs";
      moreBtn.textContent = "Load More Jobs";
      moreBtn.disabled = loadingJobs;
      moreBtn.addEventListener("click", () => {
        loadJobsPage(jobsPage + 1, true);
      });
      footer.appendChild(moreBtn);
    }
    jobsSectionEl.appendChild(footer);

    jobsSectionEl.classList.remove("hidden");
    notifySize();
  }

  function applyHostContext(ctx) {
    if (!ctx || typeof ctx !== "object") return;
    if (ctx.theme === "dark" || ctx.theme === "light") {
      document.documentElement.setAttribute("data-theme", ctx.theme);
    }
    if (ctx.styles && ctx.styles.variables && typeof ctx.styles.variables === "object") {
      for (const [key, val] of Object.entries(ctx.styles.variables)) {
        if (key.startsWith("--") && typeof val === "string") {
          document.documentElement.style.setProperty(key, val);
        }
      }
    }
  }

  function notifySize() {
    const height = document.documentElement.scrollHeight;
    if (height > 0) {
      sendNotification("ui/notifications/size-changed", { height });
    }
  }

  async function fetchPipelineProjected() {
    if (!toolArgs || refreshing) return;
    refreshing = true;
    updateActionButtons();
    showNotice("Refreshing pipeline...", false);
    try {
      const result = await sendRequest("tools/call", {
        name: "get_pipeline",
        arguments: {
          project_id: toolArgs.project_id,
          pipeline_id: toolArgs.pipeline_id,
          jmespath: PIPELINE_JMESPATH,
        },
      });
      const parsed = parseToolResultJson(result);
      if (result && result.isError) {
        showNotice((parsed && parsed._rawText) || "Failed to refresh pipeline.", true);
      } else if (isCompactEnvelope(parsed)) {
        showNotice(
          "Pipeline payload was compacted by server settings. Increase GITLAB_MCP_COMPACT_RESULT_CHARS or disable compaction for get_pipeline.",
          true
        );
      } else if (parsed && !parsed._rawText) {
        showNotice("", false);
        renderPipeline(parsed);
      }
    } catch (err) {
      showNotice(err && err.message ? err.message : "Refresh failed.", true);
    } finally {
      refreshing = false;
      updateActionButtons();
    }
  }

  async function loadJobsPage(page, append) {
    if (!toolArgs || loadingJobs) return;
    loadingJobs = true;
    updateActionButtons();
    const moreBtn = document.getElementById("btn-load-more-jobs");
    if (moreBtn) moreBtn.disabled = true;
    showNotice(append ? "Loading more pipeline jobs..." : "Loading pipeline jobs...", false);
    try {
      const result = await sendRequest("tools/call", {
        name: "list_pipeline_jobs",
        arguments: {
          project_id: toolArgs.project_id,
          pipeline_id: toolArgs.pipeline_id,
          page,
          per_page: JOBS_PER_PAGE,
          jmespath: JOBS_JMESPATH,
        },
      });
      const parsed = parseToolResultJson(result);
      if (result && result.isError) {
        showNotice((parsed && parsed._rawText) || "Failed to load pipeline jobs.", true);
      } else if (isCompactEnvelope(parsed)) {
        showNotice(
          "Job list was compacted by server settings. Increase GITLAB_MCP_COMPACT_RESULT_CHARS or disable compaction for list_pipeline_jobs.",
          true
        );
      } else if (Array.isArray(parsed)) {
        showNotice("", false);
        jobsPage = page;
        loadedJobs = append ? loadedJobs.concat(parsed) : parsed;
        hasMoreJobs = parsed.length === JOBS_PER_PAGE;
        renderJobs(loadedJobs);
      } else {
        showNotice("Unexpected job list payload.", true);
      }
    } catch (err) {
      showNotice(err && err.message ? err.message : "Could not load jobs.", true);
    } finally {
      loadingJobs = false;
      updateActionButtons();
      const updatedMoreBtn = document.getElementById("btn-load-more-jobs");
      if (updatedMoreBtn) updatedMoreBtn.disabled = false;
    }
  }

  refreshBtn.addEventListener("click", () => {
    fetchPipelineProjected();
  });

  jobsBtn.addEventListener("click", () => {
    loadedJobs = [];
    jobsPage = 0;
    hasMoreJobs = false;
    loadJobsPage(1, false);
  });

  openBtn.addEventListener("click", () => {
    if (currentPipeline && isSafeHttpUrl(currentPipeline.web_url)) {
      sendRequest("ui/open-link", { url: currentPipeline.web_url }).catch(() => {});
    }
  });

  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return;

    if (msg.id != null && !msg.method && pending.has(msg.id)) {
      const waiter = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) {
        waiter.reject(new Error(msg.error.message || "RPC error"));
      } else {
        waiter.resolve(msg.result);
      }
      return;
    }

    if (msg.method === "ui/notifications/tool-input") {
      if (msg.params && msg.params.arguments && typeof msg.params.arguments === "object") {
        toolArgs = msg.params.arguments;
        compactFallbackAttempted = false;
        loadedJobs = [];
        jobsPage = 0;
        hasMoreJobs = false;
        updateActionButtons();
      }
    } else if (msg.method === "ui/notifications/tool-result") {
      const res = msg.params;
      const parsed = parseToolResultJson(res);
      if (res && res.isError) {
        statusEl.textContent = "error";
        statusEl.className = "badge badge-failed";
        showNotice((parsed && parsed._rawText) || "Pipeline tool returned an error.", true);
        notifySize();
      } else if (isCompactEnvelope(parsed)) {
        if (toolArgs && !compactFallbackAttempted) {
          compactFallbackAttempted = true;
          fetchPipelineProjected();
        } else {
          showNotice(
            "Pipeline payload was compacted by server settings. Increase GITLAB_MCP_COMPACT_RESULT_CHARS or disable compaction for get_pipeline.",
            true
          );
          notifySize();
        }
      } else if (parsed && !parsed._rawText) {
        showNotice("", false);
        renderPipeline(parsed);
      } else {
        showNotice((parsed && parsed._rawText) || "No pipeline data received.", false);
        notifySize();
      }
    } else if (msg.method === "ui/notifications/host-context-changed") {
      applyHostContext(msg.params);
    } else if (msg.method === "ui/notifications/tool-cancelled") {
      showNotice((msg.params && msg.params.reason) || "Tool call was cancelled.", true);
      notifySize();
    } else if (msg.method === "ui/resource-teardown" && msg.id != null) {
      postRpc({ jsonrpc: "2.0", id: msg.id, result: {} });
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => notifySize()).observe(document.documentElement);
  }

  sendRequest("ui/initialize", {
    protocolVersion: PROTOCOL_VERSION,
    appInfo: { name: "gitlab-mcp-pipeline-viewer", version: APP_VERSION },
    appCapabilities: {},
  })
    .then((initResult) => {
      if (initResult && initResult.hostContext) {
        applyHostContext(initResult.hostContext);
      }
      sendNotification("ui/notifications/initialized", {});
      notifySize();
    })
    .catch(() => {});
})();
</script>
</body>
</html>
`;
}
