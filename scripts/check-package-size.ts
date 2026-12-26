#!/usr/bin/env tsx
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Measured baseline at v3.5.1: size = 463,366 B, unpackedSize = 2,031,571 B (~15% headroom).
export const DEFAULT_MAX_PACKED_SIZE_BYTES = 535_000;
export const DEFAULT_MAX_UNPACKED_SIZE_BYTES = 2_350_000;

export interface PackDryRunEntry {
  size?: unknown;
  unpackedSize?: unknown;
  entryCount?: unknown;
}

export interface PackageSizeLimits {
  maxPackedSizeBytes?: number;
  maxUnpackedSizeBytes?: number;
}

export interface PackageSizeEvaluation {
  ok: boolean;
  size: number;
  unpackedSize: number;
  entryCount: number | null;
  maxPackedSizeBytes: number;
  maxUnpackedSizeBytes: number;
  violations: string[];
}

export function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") {
    return fallback;
  }
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Expected a positive integer, got: ${value}`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive integer, got: ${value}`);
  }
  return parsed;
}

export function evaluatePackageSize(
  entry: PackDryRunEntry | null | undefined,
  limits: PackageSizeLimits = {}
): PackageSizeEvaluation {
  const maxPackedSizeBytes = limits.maxPackedSizeBytes ?? DEFAULT_MAX_PACKED_SIZE_BYTES;
  const maxUnpackedSizeBytes = limits.maxUnpackedSizeBytes ?? DEFAULT_MAX_UNPACKED_SIZE_BYTES;

  if (!entry || typeof entry.size !== "number" || typeof entry.unpackedSize !== "number") {
    throw new Error("Invalid npm pack --dry-run --json output: missing size or unpackedSize");
  }

  const violations: string[] = [];
  if (entry.size > maxPackedSizeBytes) {
    violations.push(
      `packed size ${entry.size} B exceeds budget ${maxPackedSizeBytes} B (+${entry.size - maxPackedSizeBytes} B)`
    );
  }
  if (entry.unpackedSize > maxUnpackedSizeBytes) {
    violations.push(
      `unpacked size ${entry.unpackedSize} B exceeds budget ${maxUnpackedSizeBytes} B (+${entry.unpackedSize - maxUnpackedSizeBytes} B)`
    );
  }

  return {
    ok: violations.length === 0,
    size: entry.size,
    unpackedSize: entry.unpackedSize,
    entryCount: typeof entry.entryCount === "number" ? entry.entryCount : null,
    maxPackedSizeBytes,
    maxUnpackedSizeBytes,
    violations,
  };
}

function main(): void {
  const maxPackedSizeBytes = parsePositiveInt(
    process.env.PACKAGE_MAX_SIZE_BYTES,
    DEFAULT_MAX_PACKED_SIZE_BYTES
  );
  const maxUnpackedSizeBytes = parsePositiveInt(
    process.env.PACKAGE_MAX_UNPACKED_SIZE_BYTES,
    DEFAULT_MAX_UNPACKED_SIZE_BYTES
  );

  // Uses --ignore-scripts so CI does not double-build; run `npm run build` first locally.
  const raw = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    shell: process.platform === "win32",
  });

  const parsed: unknown = JSON.parse(raw);
  const entry = (Array.isArray(parsed) ? parsed[0] : parsed) as PackDryRunEntry | undefined;
  const result = evaluatePackageSize(entry, { maxPackedSizeBytes, maxUnpackedSizeBytes });

  const formatKiB = (bytes: number): string => `${(bytes / 1024).toFixed(1)} KiB`;
  process.stdout.write(
    `Package size check: packed=${result.size} B (${formatKiB(result.size)}) / ${result.maxPackedSizeBytes} B, ` +
      `unpacked=${result.unpackedSize} B (${formatKiB(result.unpackedSize)}) / ${result.maxUnpackedSizeBytes} B` +
      (result.entryCount !== null ? `, files=${result.entryCount}` : "") +
      "\n"
  );

  if (!result.ok) {
    for (const violation of result.violations) {
      process.stderr.write(`ERROR: Package ${violation}\n`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
