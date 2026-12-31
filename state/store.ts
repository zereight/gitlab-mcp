/**
 * Opt-in local state storage for stateful features (flaky-test history, local indexes).
 *
 * Security and deployment invariants:
 * - Never touches disk unless GITLAB_MCP_STATE_DIR is explicitly configured.
 * - Automatically disabled when OAUTH_STATELESS_MODE=true so multi-pod HPA deployments
 *   never diverge across local disks.
 * - Zero native dependencies: atomic-rename versioned JSON and NDJSON files only.
 *   Intended for single-writer access per state directory; callers using `appendNdjson`
 *   should supply `maxEntries` to keep atomic full-file rewrites bounded.
 * - Enforces restrictive permissions (0o700 directories, 0o600 files on POSIX).
 * - Normalizes payloads to pure JSON before masking/scrubbing so Date values become
 *   ISO timestamps and custom `toJSON()` hooks cannot bypass secret redaction.
 * - Requires callers to wire the active MaskingEngine (`maskValue`, or explicit
 *   `undefined` when masking is disabled) and unconditionally runs built-in
 *   secret scrubbing before persisting any payload to disk.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  redactBearerTokens,
  redactGitLabTokens,
  redactPemPrivateKeys,
} from "../utils/redact-sensitive.js";
import { redactUrlSecretsInText } from "../utils/redact-url.js";

export const STATE_SCHEMA_VERSION = 1 as const;

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function scrubSecretString(text: string): string {
  return redactGitLabTokens(
    redactUrlSecretsInText(redactBearerTokens(redactPemPrivateKeys(text))),
    "[REDACTED_TOKEN]"
  );
}

function scrubPreMaskSecretsDeep(value: unknown): unknown {
  if (typeof value === "string") {
    return redactUrlSecretsInText(redactBearerTokens(value));
  }
  if (Array.isArray(value)) {
    return value.map(item => scrubPreMaskSecretsDeep(item));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [rawKey, v] of Object.entries(value as Record<string, unknown>)) {
      Object.defineProperty(out, rawKey, {
        value: scrubPreMaskSecretsDeep(v),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  return value;
}

function uniqueScrubbedKey(
  target: Record<string, unknown>,
  baseKey: string,
  nextSuffixByKey: Map<string, number>
): string {
  if (!Object.prototype.hasOwnProperty.call(target, baseKey)) {
    return baseKey;
  }
  let suffix = nextSuffixByKey.get(baseKey) ?? 2;
  while (Object.prototype.hasOwnProperty.call(target, `${baseKey}#${suffix}`)) {
    suffix += 1;
  }
  nextSuffixByKey.set(baseKey, suffix + 1);
  return `${baseKey}#${suffix}`;
}

function normalizeJsonPayload(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("LocalStateStore payload must be JSON-serializable");
  }
  return JSON.parse(serialized) as unknown;
}

function scrubBuiltinSecrets(value: unknown): unknown {
  if (typeof value === "string") {
    return scrubSecretString(value);
  }
  if (Array.isArray(value)) {
    return value.map(item => scrubBuiltinSecrets(item));
  }
  if (typeof value === "object" && value !== null) {
    // Explicit own-property definition preserves "__proto__" as an own JSON
    // property without invoking Object.prototype's setter while keeping a plain object.
    const out: Record<string, unknown> = {};
    const nextSuffixByKey = new Map<string, number>();
    for (const [rawKey, v] of Object.entries(value as Record<string, unknown>)) {
      const scrubbedKey = scrubSecretString(rawKey);
      const finalKey = uniqueScrubbedKey(out, scrubbedKey, nextSuffixByKey);
      Object.defineProperty(out, finalKey, {
        value: scrubBuiltinSecrets(v),
        enumerable: true,
        writable: true,
        configurable: true,
      });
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
   * Mandatory masking hook applied to every JSON/NDJSON payload before writing to disk
   * (in addition to the unconditional built-in secret scrubber).
   * Callers with an active MaskingEngine must pass `(value) => engine.maskValue(value)`;
   * pass `undefined` explicitly only when `GITLAB_MASKING_ENABLED` is off.
   */
  readonly maskValue: ((value: unknown) => unknown) | undefined;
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

const READ_NOFOLLOW_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);

function lstatIfExists(targetPath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function isContainedRealPath(baseReal: string, candidateReal: string): boolean {
  const relative = path.relative(baseReal, candidateReal);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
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

/**
 * Verifies that `rootDir` itself (if present) and every existing path component
 * under `rootDir` up to `targetPath` is not a symbolic link, and that existing
 * real paths remain inside the real `rootDir`.
 */
function assertNoSymlinkStatePath(rootDir: string, targetPath: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Resolved state path escapes GITLAB_MCP_STATE_DIR");
  }

  const rootStat = lstatIfExists(resolvedRoot);
  if (rootStat?.isSymbolicLink()) {
    throw new Error("Symbolic links are not allowed for GITLAB_MCP_STATE_DIR");
  }
  if (!rootStat) {
    return;
  }
  if (
    process.platform !== "win32" &&
    typeof process.getuid === "function" &&
    rootStat.uid !== process.getuid()
  ) {
    throw new Error("GITLAB_MCP_STATE_DIR must be owned by the current user");
  }

  const baseReal = fs.realpathSync(resolvedRoot);
  if (relative === "") {
    return;
  }

  const parts = relative.split(path.sep).filter(part => part.length > 0 && part !== ".");
  let current = resolvedRoot;
  for (const part of parts) {
    current = path.join(current, part);
    const st = lstatIfExists(current);
    if (!st) {
      return;
    }
    if (st.isSymbolicLink()) {
      throw new Error("Symbolic links are not allowed inside GITLAB_MCP_STATE_DIR");
    }
    const currentReal = fs.realpathSync(current);
    if (!isContainedRealPath(baseReal, currentReal)) {
      throw new Error("Resolved state path escapes GITLAB_MCP_STATE_DIR");
    }
  }
}

function ensurePrivateDir(rootDir: string, dirPath: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedDir = path.resolve(dirPath);
  assertNoSymlinkStatePath(resolvedRoot, resolvedDir);

  const rootStat = lstatIfExists(resolvedRoot);
  if (!rootStat) {
    fs.mkdirSync(resolvedRoot, { recursive: true, mode: 0o700 });
  } else if (!rootStat.isDirectory()) {
    throw new Error("GITLAB_MCP_STATE_DIR must be a directory");
  }
  if (process.platform !== "win32") {
    const postRootStat = lstatIfExists(resolvedRoot);
    if (postRootStat?.isSymbolicLink()) {
      throw new Error("Symbolic links are not allowed for GITLAB_MCP_STATE_DIR");
    }
    fs.chmodSync(resolvedRoot, 0o700);
  }

  const baseReal = fs.realpathSync(resolvedRoot);
  const relative = path.relative(resolvedRoot, resolvedDir);
  if (relative === "") {
    return;
  }
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Resolved state path escapes GITLAB_MCP_STATE_DIR");
  }

  const parts = relative.split(path.sep).filter(part => part.length > 0 && part !== ".");
  let current = resolvedRoot;
  for (const part of parts) {
    current = path.join(current, part);
    const existing = lstatIfExists(current);
    if (existing) {
      if (existing.isSymbolicLink()) {
        throw new Error("Symbolic links are not allowed inside GITLAB_MCP_STATE_DIR");
      }
      if (!existing.isDirectory()) {
        throw new Error("State directory path component is not a directory");
      }
    } else {
      fs.mkdirSync(current, { mode: 0o700 });
    }
    const verified = lstatIfExists(current);
    if (!verified || verified.isSymbolicLink() || !verified.isDirectory()) {
      throw new Error("Symbolic links are not allowed inside GITLAB_MCP_STATE_DIR");
    }
    if (!isContainedRealPath(baseReal, fs.realpathSync(current))) {
      throw new Error("Resolved state path escapes GITLAB_MCP_STATE_DIR");
    }
    if (process.platform !== "win32") {
      fs.chmodSync(current, 0o700);
    }
  }
}

function readStateFileNoFollow(rootDir: string, filePath: string): string | undefined {
  assertNoSymlinkStatePath(rootDir, filePath);
  const st = lstatIfExists(filePath);
  if (!st) {
    return undefined;
  }
  if (st.isSymbolicLink()) {
    throw new Error("Symbolic links are not allowed inside GITLAB_MCP_STATE_DIR");
  }
  const fd = fs.openSync(filePath, READ_NOFOLLOW_FLAGS);
  try {
    const fstat = fs.fstatSync(fd);
    if (fstat.isSymbolicLink() || !fstat.isFile()) {
      throw new Error("State file must be a regular file");
    }
    const baseReal = fs.realpathSync(path.resolve(rootDir));
    if (!isContainedRealPath(baseReal, fs.realpathSync(filePath))) {
      throw new Error("Resolved state path escapes GITLAB_MCP_STATE_DIR");
    }
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function writeFileAtomicPrivate(rootDir: string, filePath: string, content: string): void {
  assertNoSymlinkStatePath(rootDir, filePath);
  const dirPath = path.dirname(filePath);
  ensurePrivateDir(rootDir, dirPath);
  const tempName = `${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  const tempPath = path.join(dirPath, tempName);
  try {
    fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    if (process.platform !== "win32") {
      fs.chmodSync(tempPath, 0o600);
    }
    assertNoSymlinkStatePath(rootDir, filePath);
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
  if (
    !Object.prototype.hasOwnProperty.call(options, "maskValue") ||
    (options.maskValue !== undefined && typeof options.maskValue !== "function")
  ) {
    throw new TypeError(
      "createLocalStateStore requires an explicit maskValue callback (or undefined when masking is disabled)"
    );
  }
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
    // Normalize through JSON before both masking passes so Date instances become
    // ISO timestamps and own toJSON() hooks execute before masking/scrubbing.
    // Scrub complete Bearer and URL credentials before MaskingEngine runs so partial
    // token/JWT/IP rules cannot split a Bearer or URL userinfo value and leave its
    // suffix behind, without running broad PEM redaction across serialized JSON fields
    // before MaskingEngine detects flagged CI variables.
    const normalized = normalizeJsonPayload(data);
    const masked = maskValue
      ? normalizeJsonPayload(maskValue(scrubPreMaskSecretsDeep(normalized)))
      : normalized;
    return scrubBuiltinSecrets(masked) as T;
  }

  return {
    rootDir,

    readJson<T>(namespace: string, key: string): StateEnvelope<T> | undefined {
      const target = entryPath(namespace, key, ".json");
      const text = readStateFileNoFollow(rootDir, target);
      if (text === undefined) {
        return undefined;
      }
      const parsed: unknown = JSON.parse(text);
      return parseEnvelope<T>(parsed);
    },

    writeJson<T>(namespace: string, key: string, data: T): StateEnvelope<T> {
      const target = entryPath(namespace, key, ".json");
      const envelope: StateEnvelope<T> = {
        schemaVersion: STATE_SCHEMA_VERSION,
        updatedAt: now().toISOString(),
        data: prepareData(data),
      };
      writeFileAtomicPrivate(rootDir, target, `${JSON.stringify(envelope, null, 2)}\n`);
      return envelope;
    },

    deleteKey(namespace: string, key: string): boolean {
      let deleted = false;
      for (const ext of [".json", ".ndjson"] as const) {
        const target = entryPath(namespace, key, ext);
        assertNoSymlinkStatePath(rootDir, target);
        const st = lstatIfExists(target);
        if (st && st.isFile()) {
          fs.rmSync(target, { force: true });
          deleted = true;
        }
      }
      return deleted;
    },

    listKeys(namespace: string): string[] {
      const dir = namespaceDir(namespace);
      assertNoSymlinkStatePath(rootDir, dir);
      const st = lstatIfExists(dir);
      if (!st || !st.isDirectory()) {
        return [];
      }
      const keys = new Set<string>();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.isSymbolicLink()) {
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
      const envelope: StateEnvelope<T> = {
        schemaVersion: STATE_SCHEMA_VERSION,
        updatedAt: now().toISOString(),
        data: prepareData(record),
      };
      const existingText = readStateFileNoFollow(rootDir, target);
      const existingLines =
        existingText !== undefined
          ? existingText.split("\n").filter(line => line.trim().length > 0)
          : [];
      existingLines.push(JSON.stringify(envelope));
      const maxEntries = appendOptions.maxEntries;
      const trimmed =
        maxEntries !== undefined && Number.isInteger(maxEntries) && maxEntries > 0
          ? existingLines.slice(-maxEntries)
          : existingLines;
      writeFileAtomicPrivate(rootDir, target, `${trimmed.join("\n")}\n`);
      return envelope;
    },

    readNdjson<T>(namespace: string, key: string): StateEnvelope<T>[] {
      const target = entryPath(namespace, key, ".ndjson");
      const text = readStateFileNoFollow(rootDir, target);
      if (text === undefined) {
        return [];
      }
      const results: StateEnvelope<T>[] = [];
      for (const line of text.split("\n")) {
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
