/** Runs one resolved CLI command: help, setup, doctor, auth, or a tool. */
import { handleToolCall } from "../tools/dispatch.js";
import {
  getConfig,
  GITLAB_AUTH_COOKIE_PATH,
  GITLAB_JOB_TOKEN,
  GITLAB_PERSONAL_ACCESS_TOKEN,
  GITLAB_PERMISSION_MODE,
  GITLAB_TOOLSETS_RAW,
  IS_REMOTE,
  USE_OAUTH,
} from "../config.js";
import { getPositionalCliCommand } from "../cli-command.js";
import { runAuthCommandAsync } from "../auth-cli.js";
import { runDoctorWithOptionalProbe, packageVersion, type DoctorProbeResult } from "./doctor.js";
import { runSetup } from "./setup.js";
import { formatCliError, formatToolOutput } from "./output.js";
import { fetch as undiciFetch } from "undici";
import { getConfiguredDispatcherForUrl } from "../auth/request-context.js";
import { fetch } from "../auth/session-store.js";
import { redactUrlSecretsInError, redactUrlSecretsInErrorMessage } from "../utils/redact-url.js";
import {
  isMaskedByHandler,
  maskCliToolResult,
  toolCallContextFor,
  type MaskingEngine,
  type MaskingPolicyResolver,
} from "../masking/index.js";
import { emitStartupConfigWarnings } from "../config-startup.js";
import { redactErrorResultUrls, selectToolMaskingEngine } from "../tools/call-tool.js";
import { API_URL_SOURCE, configuredGitLabApiUrlErrors, GITLAB_API_URL } from "../config-api-url.js";
import { isPlainTextToolResult } from "../tools/plain-text-results.js";
import type { Logger } from "pino";
import type { CliResolution } from "./router.js";
import { initOAuthClient } from "../auth/init-oauth-client.js";

export interface CliRunDeps {
  readonly logger: Logger;
  readonly exitAfterFlush: (code: number) => never;
  readonly maskingPolicyResolver: MaskingPolicyResolver | undefined;
}

/** Exits the process when the command is done. Returns only when argv starts the server. */
export async function runCliCommand(
  cli: CliResolution,
  { logger, exitAfterFlush, maskingPolicyResolver }: CliRunDeps
): Promise<void> {
  if (cli.kind === "help") {
    emitStartupConfigWarnings(logger);
    process.stdout.write(cli.text);
    process.exit(0);
  }
  if (cli.kind === "usage" || cli.kind === "refused") {
    emitStartupConfigWarnings(logger);
    process.stderr.write(`${cli.message}\n`);
    process.exit(2);
  }
  if (cli.kind === "setup") {
    try {
      const result = runSetup({
        ...cli.options,
        apiUrl: getConfig("api-url", "GITLAB_API_URL", cli.options.apiUrl),
        // --api-url is a global flag, so parseArgv does not put it in setup's
        // toolFlags. Use the same source the server and doctor already resolved.
        apiUrlSource: API_URL_SOURCE,
      });
      process.stdout.write(result.text);
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(2);
    }
  }
  if (cli.kind === "doctor") {
    try {
      const report = await runDoctorWithOptionalProbe({
        credentials: {
          hasPersonalAccessToken: Boolean(GITLAB_PERSONAL_ACCESS_TOKEN),
          hasJobToken: Boolean(GITLAB_JOB_TOKEN),
          hasCookie: Boolean(GITLAB_AUTH_COOKIE_PATH),
          useOAuth: USE_OAUTH,
        },
        apiUrl: GITLAB_API_URL,
        apiUrlErrors: configuredGitLabApiUrlErrors(),
        permissionMode: GITLAB_PERMISSION_MODE,
        toolsetsRaw: GITLAB_TOOLSETS_RAW,
        version: packageVersion(),
        probe: cli.probe ? probeGitLabUser : undefined,
      });
      process.stdout.write(report.text);
      process.exit(report.ok ? 0 : 1);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }
  if (cli.kind === "auth" || getPositionalCliCommand(process.argv) === "auth") {
    try {
      const dispatcher = getConfiguredDispatcherForUrl(GITLAB_API_URL);
      await runAuthCommandAsync(
        dispatcher
          ? {
              fetchImpl: (input, init) =>
                undiciFetch(String(input), {
                  method: init?.method,
                  headers: init?.headers as Record<string, string> | undefined,
                  body: typeof init?.body === "string" ? init.body : undefined,
                  redirect: init?.redirect as "manual" | "follow" | "error" | undefined,
                  signal: init?.signal ?? undefined,
                  dispatcher,
                }) as unknown as Promise<globalThis.Response>,
            }
          : undefined
      );
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${redactUrlSecretsInErrorMessage(error)}\n`);
      logger.error({ err: error }, "auth command failed");
      exitAfterFlush(1);
    }
  }
  if (cli.kind === "run") {
    emitStartupConfigWarnings(logger);
    if (!hasCliCredentials()) {
      process.stderr.write(
        "Missing GitLab credentials. Set --token or GITLAB_PERSONAL_ACCESS_TOKEN, or run `auth` with GITLAB_USE_OAUTH=true.\n"
      );
      process.exit(2);
    }
    const apiUrlErrors = configuredGitLabApiUrlErrors();
    if (apiUrlErrors.length > 0) {
      process.stderr.write(apiUrlErrors.map(error => `${error}\n`).join(""));
      process.exit(2);
    }
    let maskingEngine: MaskingEngine | undefined;
    try {
      initOAuthClient();
      maskingEngine = selectToolMaskingEngine(maskingPolicyResolver, cli.toolName, cli.args);
      const result = await handleToolCall(
        { name: cli.toolName, arguments: cli.args },
        toolCallContextFor(maskingEngine)
      );
      const masked = maskCliToolResult(
        isMaskedByHandler(result) ? undefined : maskingEngine,
        isPlainTextToolResult(cli.toolName, IS_REMOTE),
        redactErrorResultUrls(result)
      );
      const formatted = formatToolOutput({
        result: masked,
        mode: cli.output,
        tableSpec: cli.tableSpec,
      });
      if (formatted.stderr) {
        process.stderr.write(formatted.stderr);
      }
      process.stdout.write(formatted.stdout);
      process.exit(formatted.isError ? 1 : 0);
    } catch (error) {
      if (maskingEngine) {
        const safeError = maskingEngine.maskError(redactUrlSecretsInError(error));
        process.stderr.write(formatCliError(safeError));
        // Not `err`: the stack and the cause still hold the unmasked text.
        logger.error(
          { error: safeError instanceof Error ? safeError.message : String(safeError) },
          "cli command failed"
        );
      } else {
        process.stderr.write(formatCliError(error));
        logger.error({ err: error }, "cli command failed");
      }
      exitAfterFlush(1);
    }
  }
}

function hasCliCredentials(): boolean {
  return Boolean(
    GITLAB_PERSONAL_ACCESS_TOKEN || GITLAB_JOB_TOKEN || GITLAB_AUTH_COOKIE_PATH || USE_OAUTH
  );
}

async function probeGitLabUser(apiUrl: string): Promise<DoctorProbeResult> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (GITLAB_PERSONAL_ACCESS_TOKEN) {
    headers["PRIVATE-TOKEN"] = GITLAB_PERSONAL_ACCESS_TOKEN;
  } else if (GITLAB_JOB_TOKEN) {
    headers["JOB-TOKEN"] = GITLAB_JOB_TOKEN;
  }
  const dispatcher = getConfiguredDispatcherForUrl(apiUrl);
  try {
    const response = await fetch(`${apiUrl.replace(/\/$/, "")}/user`, {
      headers,
      ...(dispatcher ? { dispatcher } : {}),
    });
    if (response.ok) {
      return { ok: true, status: response.status, detail: `GET /user ${response.status}` };
    }
    return {
      ok: false,
      status: response.status,
      detail: `GET /user ${response.status} ${response.statusText}`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
