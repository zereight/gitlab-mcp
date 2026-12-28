/**
 * Opt-in local state storage for stateful features (flaky-test history, local indexes).
 *
 * Security and deployment invariants:
 * - Never touches disk unless GITLAB_MCP_STATE_DIR is explicitly configured.
 * - Automatically disabled when OAUTH_STATELESS_MODE=true so multi-pod HPA deployments
 *   never diverge across local disks.
 * - Zero native dependencies: atomic-rename versioned JSON and NDJSON files only.
 * - Enforces restrictive permissions (0o700 directories, 0o600 files on POSIX).
 * - Applies an optional masking callback before persisting any payload to disk.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const STATE_SCHEMA_VERSION = 1 as const;

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BUILTIN_SECRET_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly replacement: string;
}[] = [
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED PRIVATE KEY]",
  },
  {
    pattern: /\bgl(?:pat|dt|rt|pt|ft|oas|soat)-[A-Za-z0-9._-]{10,}/gi,
    replacement: "[REDACTED_TOKEN]",
  },
  {
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: "Bearer [REDACTED]",
  },
];

function scrubBuiltinSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    let scrubbed = value;
    for (const rule of BUILTIN_SECRET_PATTERNS) {
      scrubbed = scrubbed.replace(rule.pattern, rule.replacement);
    }
    return scrubbed;
  }
  if (Array.isArray(value)) {
    return value.map(item => scrubBuiltinSecrets(item));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubBuiltinSecrets(v);
    }
    return out;
  }
  return value;
}

export interface StateEnvelope<T> {
  readonly schemaVersion: typeof STATE_SCHEMA_VERSION;
  readonly updatedAt: string;
  readonly data: T;
}

export interface ResolveLocalStateDirInput {
  readonly stateDir: string | undefined;
  readonly statelessMode: boolean;
  readonly warn?: (message: string) => void;
}

/**
 * Resolves the effective local state directory.
 * Returns undefined when disabled or when OAUTH_STATELESS_MODE=true.
 */
export function resolveLocalStateDir(input: ResolveLocalStateDirInput): string | undefined {
  const trimmed = input.stateDir?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (input.statelessMode) {
    input.warn?.(
      "GITLAB_MCP_STATE_DIR is ignored because OAUTH_STATELESS_MODE=true; local disk state is disabled in stateless mode"
    );
    return undefined;
  }
  return path.resolve(trimmed);
}

export interface LocalStateStoreOptions {
  readonly rootDir: string;
  /**
   * Applied to every JSON/NDJSON payload before writing to disk.
   * Callers with an active MaskingEngine should pass `(value) => engine.maskValue(value)`.
   */
  readonly maskValue?: (value: unknown) => unknown;
  readonly now?: () => Date;
}

export interface AppendNdjsonOptions {
  /** If set, keeps only the newest `maxEntries` lines after appending. */
  readonly maxEntries?: number;
}

export interface LocalStateStore {
  readonly rootDir: string;
  readJson<T>(namespace: string, key: string): StateEnvelope<T> | undefined;
  writeJson<T>(namespace: string, key: string, data: T): StateEnvelope<T>;
  deleteKey(namespace: string, key: string): boolean;
  listKeys(namespace: string): string[];
  appendNdjson<T>(
    namespace: string,
    key: string,
    record: T,
    options?: AppendNdjsonOptions
  ): StateEnvelope<T>;
  readNdjson<T>(namespace: string, key: string): StateEnvelope<T>[];
}

function validateSegment(label: string, segment: string): string {
  if (!SAFE_SEGMENT.test(segment) || segment === "." || segment === "..") {
    throw new Error(
      `Invalid state ${label}: "${segment}". Use 1-64 characters matching [A-Za-z0-9._-] starting with an alphanumeric character.`
    );
  }
  return segment;
}

function assertContained(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Resolved state path escapes GITLAB_MCP_STATE_DIR");
  }
  return resolvedTarget;
}

function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    fs.chmodSync(dirPath, 0o700);
  }
}

function writeFileAtomicPrivate(filePath: string, content: string): void {
  const dirPath = path.dirname(filePath);
  ensurePrivateDir(dirPath);
  const tempName = `${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(dirPath, tempName);
  try {
    fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    if (process.platform !== "win32") {
      fs.chmodSync(tempPath, 0o600);
    }
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup of temp file
    }
    throw error;
  }
}

function parseEnvelope<T>(raw: unknown): StateEnvelope<T> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  if (
    record.schemaVersion !== STATE_SCHEMA_VERSION ||
    typeof record.updatedAt !== "string" ||
    !("data" in record)
  ) {
    return undefined;
  }
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    updatedAt: record.updatedAt,
    data: record.data as T,
  };
}

export function createLocalStateStore(options: LocalStateStoreOptions): LocalStateStore {
  const rootDir = path.resolve(options.rootDir);
  const versionedRoot = path.join(rootDir, `v${STATE_SCHEMA_VERSION}`);
  const now = options.now ?? (() => new Date());
  const maskValue = options.maskValue;

  function namespaceDir(namespace: string): string {
    const safeNs = validateSegment("namespace", namespace);
    return assertContained(rootDir, path.join(versionedRoot, safeNs));
  }

  function entryPath(namespace: string, key: string, ext: ".json" | ".ndjson"): string {
    const safeKey = validateSegment("key", key);
    return assertContained(rootDir, path.join(namespaceDir(namespace), `${safeKey}${ext}`));
  }

  function prepareData<T>(data: T): T {
    const masked = maskValue ? maskValue(data) : data;
    return scrubBuiltinSecrets(masked) as T;
  }

  return {
    rootDir,

    readJson<T>(namespace: string, key: string): StateEnvelope<T> | undefined {
      const target = entryPath(namespace, key, ".json");
      if (!fs.existsSync(target)) {
        return undefined;
      }
      const text = fs.readFileSync(target, "utf8");
      const parsed: unknown = JSON.parse(text);
      return parseEnvelope<T>(parsed);
    },

    writeJson<T>(namespace: string, key: string, data: T): StateEnvelope<T> {
      const target = entryPath(namespace, key, ".json");
      ensurePrivateDir(rootDir);
      ensurePrivateDir(versionedRoot);
      const envelope: StateEnvelope<T> = {
        schemaVersion: STATE_SCHEMA_VERSION,
        updatedAt: now().toISOString(),
        data: prepareData(data),
      };
      writeFileAtomicPrivate(target, `${JSON.stringify(envelope, null, 2)}\n`);
      return envelope;
    },

    deleteKey(namespace: string, key: string): boolean {
      let deleted = false;
      for (const ext of [".json", ".ndjson"] as const) {
        const target = entryPath(namespace, key, ext);
        if (fs.existsSync(target)) {
          fs.rmSync(target, { force: true });
          deleted = true;
        }
      }
      return deleted;
    },

    listKeys(namespace: string): string[] {
      const dir = namespaceDir(namespace);
      if (!fs.existsSync(dir)) {
        return [];
      }
      const keys = new Set<string>();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile()) {
          continue;
        }
        if (entry.name.endsWith(".json")) {
          keys.add(entry.name.slice(0, -".json".length));
        } else if (entry.name.endsWith(".ndjson")) {
          keys.add(entry.name.slice(0, -".ndjson".length));
        }
      }
      return [...keys].sort();
    },

    appendNdjson<T>(
      namespace: string,
      key: string,
      record: T,
      appendOptions: AppendNdjsonOptions = {}
    ): StateEnvelope<T> {
      const target = entryPath(namespace, key, ".ndjson");
      ensurePrivateDir(rootDir);
      ensurePrivateDir(versionedRoot);
      const envelope: StateEnvelope<T> = {
        schemaVersion: STATE_SCHEMA_VERSION,
        updatedAt: now().toISOString(),
        data: prepareData(record),
      };
      const existingLines = fs.existsSync(target)
        ? fs
            .readFileSync(target, "utf8")
            .split("\n")
            .filter(line => line.trim().length > 0)
        : [];
      existingLines.push(JSON.stringify(envelope));
      const maxEntries = appendOptions.maxEntries;
      const trimmed =
        maxEntries !== undefined && Number.isInteger(maxEntries) && maxEntries > 0
          ? existingLines.slice(-maxEntries)
          : existingLines;
      writeFileAtomicPrivate(target, `${trimmed.join("\n")}\n`);
      return envelope;
    },

    readNdjson<T>(namespace: string, key: string): StateEnvelope<T>[] {
      const target = entryPath(namespace, key, ".ndjson");
      if (!fs.existsSync(target)) {
        return [];
      }
      const results: StateEnvelope<T>[] = [];
      for (const line of fs.readFileSync(target, "utf8").split("\n")) {
        const trimmed = line.trim();
        if (trimmed.length === 0) {
          continue;
        }
        const parsed = parseEnvelope<T>(JSON.parse(trimmed));
        if (parsed !== undefined) {
          results.push(parsed);
        }
      }
      return results;
    },
  };
}
