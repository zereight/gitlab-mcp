/**
 * Server launcher utility for testing different transport modes
 * Manages server processes and provides clean shutdown
 */

import { spawn, ChildProcess } from "child_process";
import * as path from "path";

export const HOST = process.env.HOST || "127.0.0.1";

export enum TransportMode {
  STDIO = "stdio",
  SSE = "sse",
  STREAMABLE_HTTP = "streamable-http",
}

export interface ServerConfig {
  mode: TransportMode;
  port?: number;
  env?: Record<string, string>;
  timeout?: number;
}

export interface ServerInstance {
  process: ChildProcess;
  port?: number;
  mode: TransportMode;
  kill: () => void;
}

/**
 * Launch a server with specified configuration
 */
export async function launchServer(config: ServerConfig): Promise<ServerInstance> {
  console.log("Launcher: launchServer function entered.");
  const { mode, port = 3002, env = {}, timeout = 3000 } = config;

  // Prepare environment variables based on transport mode
  // Use same configuration pattern as existing validate-api.js
  const GITLAB_TOKEN = process.env.GITLAB_TOKEN_TEST || process.env.GITLAB_TOKEN;
  const TEST_PROJECT_ID = process.env.TEST_PROJECT_ID;

  // Check which auth modes are active
  const isRemoteAuth = env.REMOTE_AUTHORIZATION === "true";
  const isMcpOAuth = env.GITLAB_MCP_OAUTH === "true";
  // Both REMOTE_AUTHORIZATION and GITLAB_MCP_OAUTH manage tokens at the HTTP layer;
  // neither requires a pre-configured GITLAB_TOKEN on the server process.
  const isServerManagedAuth = isRemoteAuth || isMcpOAuth;

  // Validate that we have required configuration (unless using a server-managed auth mode)
  if (!GITLAB_TOKEN && !isServerManagedAuth) {
    throw new Error(
      "GITLAB_TOKEN_TEST or GITLAB_TOKEN environment variable is required for server testing"
    );
  }
  if (!TEST_PROJECT_ID && !isServerManagedAuth && env.ENABLE_DYNAMIC_API_URL !== "true") {
    throw new Error("TEST_PROJECT_ID environment variable is required for server testing");
  }

  const serverEnv: Record<string, string> = {
    ...process.env,
    ...env,
  } as Record<string, string>;

  // Only set GITLAB_PERSONAL_ACCESS_TOKEN if not using a server-managed auth mode
  if (!isServerManagedAuth && GITLAB_TOKEN) {
    serverEnv.GITLAB_PERSONAL_ACCESS_TOKEN = GITLAB_TOKEN;
  }

  // Set transport-specific environment variables
  switch (mode) {
    case TransportMode.SSE:
      serverEnv.SSE = "true";
      serverEnv.PORT = port.toString();
      break;
    case TransportMode.STREAMABLE_HTTP:
      serverEnv.STREAMABLE_HTTP = "true";
      serverEnv.PORT = port.toString();
      break;
    case TransportMode.STDIO:
      // Stdio mode doesn't need port configuration - uses process communication
      throw new Error(
        `${TransportMode.STDIO} mode is not supported for server testing, because it uses process communication.`
      );
  }

  const serverPath = path.resolve(process.cwd(), "build/index.js");

  console.log("Launcher: Spawning server process", { mode, port });
  const serverProcess = spawn("node", [serverPath], {
    env: serverEnv,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    detached: false,
  });
  console.log(`Launcher: Server process spawned with PID: ${serverProcess.pid}`);
  console.log("Launcher: Server process spawned.");

  // Wait for server to start
  await waitForServerStart(serverProcess, mode, port, timeout);

  const instance: ServerInstance = {
    process: serverProcess,
    port: port,
    mode,
    kill: () => {
      if (!serverProcess.killed) {
        serverProcess.kill("SIGTERM");

        // Force kill if not terminated within 5 seconds
        const forceKillTimer = setTimeout(() => {
          if (!serverProcess.killed) {
            serverProcess.kill("SIGKILL");
          }
        }, 5000);
        forceKillTimer.unref();
      }
    },
  };

  return instance;
}

/**
 * Wait for server to start based on transport mode
 */
async function waitForServerStart(
  process: ChildProcess,
  mode: TransportMode,
  port: number,
  timeout: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Server failed to start within ${timeout}ms for mode ${mode}`));
    }, timeout);

    let outputBuffer = "";

    const onData = (data: Buffer) => {
      try {
        const output = data.toString();
        console.log(`[Server Output]: ${output}`);
        outputBuffer += output;
      } catch (e) {
        console.error("Error converting server output to string:", e);
        reject(e);
        return;
      }

      // Check for server start messages
      const startMessages = [
        "Starting GitLab MCP Server with stdio transport",
        "Starting GitLab MCP Server with SSE transport",
        "Starting GitLab MCP Server with Streamable HTTP transport",
        "GitLab MCP Server running",
        `port ${port}`,
      ];

      const hasStartMessage = startMessages.some(msg => outputBuffer.includes(msg));

      if (hasStartMessage) {
        clearTimeout(timer);
        // process.stdout?.removeListener('data', onData);
        // process.stderr?.removeListener('data', onData);

        // Additional wait for HTTP servers to be fully ready
        if (mode !== TransportMode.STDIO) {
          setTimeout(resolve, 1000);
        } else {
          resolve();
        }
      }
    };

    const onError = (error: Error) => {
      clearTimeout(timer);
      reject(new Error(`Server process error: ${error.message}`));
    };

    const onExit = (code: number | null) => {
      console.log(`[Launcher DEBUG] Process ${process.pid} exited with code ${code}`);
      // We don't reject here immediately, we wait for 'close' to ensure streams are flushed
    };

    const onClose = (code: number | null) => {
      console.log(`[Launcher DEBUG] Process ${process.pid} closed with code ${code}`);
      clearTimeout(timer);
      reject(new Error(`Server process exited with code ${code} before starting`));
    };

    process.stdout?.on("data", onData);
    process.on("close", onClose);
    process.stderr?.on("data", onData);
    process.on("error", onError);
    process.on("exit", onExit);
  });
}

/**
 * Find an available port starting from a base port.
 *
 * The probe binds `host`, which must be the address the server will listen on
 * (HOST unless the caller launches on another one). A probe on the wildcard
 * address succeeds on macOS while another server holds the same port on
 * 127.0.0.1, so the next server would be given a port that is taken.
 */
export async function findAvailablePort(
  basePort: number = 3002,
  host: string = HOST
): Promise<number> {
  const net = await import("net");

  return new Promise((resolve, reject) => {
    const server = net.createServer();

    server.listen(basePort, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : basePort;

      server.close(() => resolve(port));
    });

    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        // Port is in use, try next one
        resolve(findAvailablePort(basePort + 1, host));
      } else {
        reject(err);
      }
    });
  });
}

/**
 * Clean shutdown for multiple server instances
 */
export function cleanupServers(servers: ServerInstance[]): void {
  servers.forEach(server => {
    try {
      server.kill();
    } catch (error) {
      console.warn(`Failed to kill server process: ${error}`);
    }
  });
}

/**
 * Health check response interface
 */
export interface HealthCheckResponse {
  status: string;
  version: string;
  transport: string;
  activeSessions?: number;
}

/**
 * Create AbortController with timeout
 */
export function createTimeoutController(timeout: number): AbortController {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), timeout);
  return controller;
}

/**
 * Check if a health endpoint is responding
 */
export async function checkHealthEndpoint(
  port: number,
  maxRetries: number = 5
): Promise<HealthCheckResponse> {
  let lastError: Error;

  for (let i = 0; i < maxRetries; i++) {
    try {
      const controller = createTimeoutController(5000);
      const response = await fetch(`http://${HOST}:${port}/health`, {
        method: "GET",
        signal: controller.signal,
      });

      if (response.ok) {
        const healthData = (await response.json()) as HealthCheckResponse;
        return healthData;
      } else {
        throw new Error(`Health check failed with status ${response.status}`);
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        lastError = new Error("Request timeout after 5000ms");
      } else {
        lastError = error instanceof Error ? error : new Error(String(error));
      }

      if (i < maxRetries - 1) {
        // Wait before retry
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  }

  throw lastError!;
}
