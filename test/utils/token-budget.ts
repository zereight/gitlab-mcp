/**
 * cl100k_base token budget for the MCP startup handshake.
 *
 * Used by test/tools-list-budget.test.ts (measures the server) and
 * test/utils/token-budget.test.ts (unit tests). The budget data lives in
 * test/fixtures/tools-list-token-budget.json.
 *
 * Tokens come from the real cl100k_base tokenizer (the gpt-tokenizer
 * devDependency). There is no byte-based fallback: when the tokenizer cannot
 * load or miscounts a known string, the budget fails.
 */
import fs from "node:fs";

export const TOKENIZER_MODULE = "gpt-tokenizer/encoding/cl100k_base";

/**
 * Known cl100k_base counts. The second string tells encodings apart:
 * o200k_base counts 9 tokens and UTF-8 bytes / 4 gives 11.
 */
export const TOKENIZER_PROBES: readonly { readonly text: string; readonly tokens: number }[] = [
  { text: "hello world", tokens: 2 },
  { text: "GitLab merge_request_iid=123 프로젝트", tokens: 13 },
];

export const PROFILE_IDS = ["default", "slim", "micro", "readonly", "all"] as const;
export type ProfileId = (typeof PROFILE_IDS)[number];

export const UPDATE_ENV = "UPDATE_TOKEN_BUDGET";
export const UPDATE_COMMAND = "npm run test:token-budget:update";

/** Raised ceilings must stay within this factor of the recorded measurement. */
export const MAX_CEILING_FACTOR = 1.25;

export type CountTokens = (text: string) => number;

export class TokenizerUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TokenizerUnavailableError";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Loads cl100k_base and checks it against TOKENIZER_PROBES.
 * Throws TokenizerUnavailableError instead of estimating from bytes.
 */
export async function loadCl100kTokenizer(
  importTokenizer: () => Promise<unknown> = () => import("gpt-tokenizer/encoding/cl100k_base")
): Promise<CountTokens> {
  const noFallback =
    "The token budget has no byte-count fallback. Run `npm ci` so the gpt-tokenizer " +
    "devDependency is installed.";

  let loaded: unknown;
  try {
    loaded = await importTokenizer();
  } catch (error) {
    throw new TokenizerUnavailableError(
      `Could not load the cl100k_base tokenizer (${TOKENIZER_MODULE}): ${errorMessage(error)}. ${noFallback}`,
      { cause: error }
    );
  }

  const countTokens = isRecord(loaded) ? loaded.countTokens : undefined;
  if (typeof countTokens !== "function") {
    throw new TokenizerUnavailableError(
      `${TOKENIZER_MODULE} does not export countTokens(). ${noFallback}`
    );
  }

  // Count text that looks like a special token (<|endoftext|>) as plain text.
  const count: CountTokens = text => {
    const tokens: unknown = countTokens(text, { disallowedSpecial: new Set<string>() });
    if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) {
      throw new TokenizerUnavailableError(
        `${TOKENIZER_MODULE} returned ${String(tokens)} instead of a token count. ${noFallback}`
      );
    }
    return tokens;
  };

  for (const probe of TOKENIZER_PROBES) {
    let tokens: number;
    try {
      tokens = count(probe.text);
    } catch (error) {
      throw new TokenizerUnavailableError(
        `cl100k_base self-check threw on ${JSON.stringify(probe.text)}: ${errorMessage(error)}. ${noFallback}`,
        { cause: error }
      );
    }
    if (tokens !== probe.tokens) {
      throw new TokenizerUnavailableError(
        `cl100k_base self-check failed: ${JSON.stringify(probe.text)} counted ${tokens} ` +
          `tokens, expected ${probe.tokens}. ${noFallback}`
      );
    }
  }

  return count;
}

export interface HandshakeTokens {
  /** Whole initialize result: protocolVersion, capabilities, serverInfo, instructions. */
  readonly initialize: number;
  /** The instructions string alone. Already part of `initialize`; not added to `total`. */
  readonly instructions: number;
  readonly toolsList: number;
  readonly resourcesList: number;
  readonly resourceTemplatesList: number;
  readonly promptsList: number;
  /** initialize + toolsList + resourcesList + resourceTemplatesList + promptsList. */
  readonly total: number;
}

export interface HandshakeMeasurement {
  readonly toolCount: number;
  readonly toolsListBytes: number;
  readonly tokens: HandshakeTokens;
}

export interface RecordedMeasurement extends HandshakeMeasurement {
  readonly date: string;
}

export interface BudgetCeiling {
  readonly toolCountMin: number;
  readonly toolCountMax: number;
  readonly toolsListBytes: number;
  readonly toolsListTokens: number;
  readonly totalTokens: number;
}

export interface ProfileBudget {
  readonly measured: RecordedMeasurement;
  readonly ceiling: BudgetCeiling;
}

export interface BudgetFixture {
  readonly [key: string]: unknown;
  readonly profiles: Readonly<Record<ProfileId, ProfileBudget>>;
}

export function sumHandshakeTokens(parts: Omit<HandshakeTokens, "total">): HandshakeTokens {
  return {
    ...parts,
    total:
      parts.initialize +
      parts.toolsList +
      parts.resourcesList +
      parts.resourceTemplatesList +
      parts.promptsList,
  };
}

function readCount(source: Record<string, unknown>, key: string, where: string): number {
  const value = source[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${where}.${key} must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
  return value;
}

function readRecord(source: Record<string, unknown>, key: string, where: string) {
  const value = source[key];
  if (!isRecord(value)) {
    throw new Error(`${where}.${key} must be an object`);
  }
  return value;
}

const TOKEN_KEYS = [
  "initialize",
  "instructions",
  "toolsList",
  "resourcesList",
  "resourceTemplatesList",
  "promptsList",
  "total",
] as const;

const CEILING_KEYS = [
  "toolCountMin",
  "toolCountMax",
  "toolsListBytes",
  "toolsListTokens",
  "totalTokens",
] as const;

function parseProfile(raw: unknown, where: string): ProfileBudget {
  if (!isRecord(raw)) {
    throw new Error(`${where} must be an object`);
  }
  const measuredRaw = readRecord(raw, "measured", where);
  const tokensRaw = readRecord(measuredRaw, "tokens", `${where}.measured`);
  const ceilingRaw = readRecord(raw, "ceiling", where);

  const date = measuredRaw.date;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`${where}.measured.date must be YYYY-MM-DD, got ${JSON.stringify(date)}`);
  }

  const tokenEntries = TOKEN_KEYS.map(
    key => [key, readCount(tokensRaw, key, `${where}.measured.tokens`)] as const
  );
  const tokens = Object.fromEntries(tokenEntries) as unknown as HandshakeTokens;
  const expectedTotal = sumHandshakeTokens(tokens).total;
  if (tokens.total !== expectedTotal) {
    throw new Error(
      `${where}.measured.tokens.total is ${tokens.total}, but its parts add up to ${expectedTotal}`
    );
  }

  const ceilingEntries = CEILING_KEYS.map(
    key => [key, readCount(ceilingRaw, key, `${where}.ceiling`)] as const
  );
  const ceiling = Object.fromEntries(ceilingEntries) as unknown as BudgetCeiling;
  if (ceiling.toolCountMin > ceiling.toolCountMax) {
    throw new Error(`${where}.ceiling.toolCountMin is greater than toolCountMax`);
  }

  return {
    measured: {
      date,
      toolCount: readCount(measuredRaw, "toolCount", `${where}.measured`),
      toolsListBytes: readCount(measuredRaw, "toolsListBytes", `${where}.measured`),
      tokens,
    },
    ceiling,
  };
}

/** Validates the fixture shape. A missing or misspelled field throws instead of skipping a check. */
export function parseBudgetFixture(raw: unknown): BudgetFixture {
  if (!isRecord(raw)) {
    throw new Error("token budget fixture must be a JSON object");
  }
  const profilesRaw = readRecord(raw, "profiles", "fixture");
  const keys = Object.keys(profilesRaw).sort();
  const expected = [...PROFILE_IDS].sort();
  if (JSON.stringify(keys) !== JSON.stringify(expected)) {
    throw new Error(
      `fixture.profiles must have exactly ${expected.join(", ")}; found ${keys.join(", ") || "none"}`
    );
  }
  const profiles = Object.fromEntries(
    PROFILE_IDS.map(id => [id, parseProfile(profilesRaw[id], `fixture.profiles.${id}`)])
  ) as Record<ProfileId, ProfileBudget>;
  return { ...raw, profiles };
}

export function readBudgetFixture(filePath: string): BudgetFixture {
  return parseBudgetFixture(JSON.parse(fs.readFileSync(filePath, "utf8")));
}

/** Returns one message per broken limit; an empty list means the profile is within budget. */
export function checkBudget(measured: HandshakeMeasurement, ceiling: BudgetCeiling): string[] {
  const violations: string[] = [];
  if (measured.toolCount < ceiling.toolCountMin || measured.toolCount > ceiling.toolCountMax) {
    violations.push(
      `lists ${measured.toolCount} tools, expected ${ceiling.toolCountMin}-${ceiling.toolCountMax}`
    );
  }
  if (measured.toolsListBytes > ceiling.toolsListBytes) {
    violations.push(
      `tools/list is ${measured.toolsListBytes} bytes of JSON, over the ${ceiling.toolsListBytes} byte ceiling`
    );
  }
  if (measured.tokens.toolsList > ceiling.toolsListTokens) {
    violations.push(
      `tools/list is ${measured.tokens.toolsList} cl100k tokens, over the ${ceiling.toolsListTokens} token ceiling`
    );
  }
  if (measured.tokens.total > ceiling.totalTokens) {
    violations.push(
      `the startup handshake is ${measured.tokens.total} cl100k tokens, over the ${ceiling.totalTokens} token ceiling`
    );
  }
  return violations;
}

/**
 * Checks the recorded numbers against their ceilings: each ceiling must be at
 * least the recorded value and at most MAX_CEILING_FACTOR times it, so a
 * ceiling cannot be raised far past what was measured.
 */
export function checkCeilingHeadroom(budget: ProfileBudget): string[] {
  const pairs: [string, number, number][] = [
    ["toolsListBytes", budget.measured.toolsListBytes, budget.ceiling.toolsListBytes],
    ["toolsListTokens", budget.measured.tokens.toolsList, budget.ceiling.toolsListTokens],
    ["totalTokens", budget.measured.tokens.total, budget.ceiling.totalTokens],
  ];
  const problems: string[] = [];
  for (const [name, recorded, ceiling] of pairs) {
    if (ceiling < recorded) {
      problems.push(`ceiling.${name} ${ceiling} is below the recorded ${recorded}`);
    } else if (ceiling > Math.ceil(recorded * MAX_CEILING_FACTOR)) {
      problems.push(
        `ceiling.${name} ${ceiling} is more than ${MAX_CEILING_FACTOR}x the recorded ${recorded}`
      );
    }
  }
  const { toolCount } = budget.measured;
  if (toolCount < budget.ceiling.toolCountMin || toolCount > budget.ceiling.toolCountMax) {
    problems.push(
      `recorded toolCount ${toolCount} is outside ${budget.ceiling.toolCountMin}-${budget.ceiling.toolCountMax}`
    );
  }
  return problems;
}

/** Rounds measured * 1.12 up to a multiple of `step`. Printed by the update; never written. */
export function suggestCeiling(measured: number, step: number): number {
  return Math.ceil((measured * 1.12) / step) * step;
}

function isSet(value: string | undefined): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== "" && normalized !== "0" && normalized !== "false";
}

export function isCiEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return isSet(env.CI) || isSet(env.GITHUB_ACTIONS);
}

export function isUpdateRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[UPDATE_ENV] === "1";
}

/** Throws when an update is requested in CI. CI only checks the budget; it never rewrites it. */
export function assertUpdateAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (isUpdateRequested(env) && isCiEnvironment(env)) {
    throw new Error(
      `${UPDATE_ENV}=1 is refused in CI (CI or GITHUB_ACTIONS is set). Run ${UPDATE_COMMAND} ` +
        "locally and commit test/fixtures/tools-list-token-budget.json."
    );
  }
}

/** Returns the fixture with new `measured` blocks. Ceilings are copied unchanged. */
export function withMeasured(
  fixture: BudgetFixture,
  measurements: ReadonlyMap<ProfileId, HandshakeMeasurement>,
  date: string
): BudgetFixture {
  const profiles = Object.fromEntries(
    PROFILE_IDS.map(id => {
      const current = fixture.profiles[id];
      const next = measurements.get(id);
      if (next === undefined) {
        throw new Error(`no measurement for profile ${id}; fixture not updated`);
      }
      const measured: RecordedMeasurement = {
        date,
        toolCount: next.toolCount,
        toolsListBytes: next.toolsListBytes,
        tokens: next.tokens,
      };
      return [id, { measured, ceiling: current.ceiling }];
    })
  ) as Record<ProfileId, ProfileBudget>;
  return { ...fixture, profiles };
}

export function formatFixture(fixture: BudgetFixture): string {
  return `${JSON.stringify(fixture, null, 2)}\n`;
}
