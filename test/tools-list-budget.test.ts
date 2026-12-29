/**
 * Startup handshake token budget (cl100k_base).
 *
 * At session start a client receives the initialize result (with
 * `instructions`), tools/list, resources/list, resources/templates/list and
 * prompts/list. This suite starts build/index.js over stdio for each profile,
 * counts the compact JSON of each raw JSON-RPC `result` with the real
 * cl100k_base tokenizer, and fails when:
 *
 * - tools/list tokens or the handshake total go over the profile ceiling,
 * - tools/list JSON bytes go over the byte ceiling,
 * - the tool count leaves its min-max band,
 * - the tokenizer cannot load or miscounts a known string (no bytes / 4 fallback).
 *
 * Budgets live in test/fixtures/tools-list-token-budget.json. Raise a ceiling
 * only for an intended change to the tool set, a description, or a schema, and
 * say so in the PR. Prefer trimming the text first.
 *
 *   npm run test:token-budget:update
 *
 * rewrites the `measured` blocks only. Ceilings are edited by hand, and the
 * update refuses to run when CI or GITHUB_ACTIONS is set.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import { StdioTestClient } from "./clients/stdio-client.js";
import {
  PROFILE_IDS,
  TOKENIZER_PROBES,
  UPDATE_COMMAND,
  assertUpdateAllowed,
  checkBudget,
  checkCeilingHeadroom,
  formatFixture,
  isUpdateRequested,
  loadCl100kTokenizer,
  readBudgetFixture,
  suggestCeiling,
  sumHandshakeTokens,
  withMeasured,
  type CountTokens,
  type HandshakeMeasurement,
  type ProfileId,
} from "./utils/token-budget.js";

const SERVER_PATH = path.resolve("build/index.js");
const FIXTURE_PATH = path.resolve("test/fixtures/tools-list-token-budget.json");
const FIXTURE_DISPLAY_PATH = "test/fixtures/tools-list-token-budget.json";

const PROFILES: readonly {
  readonly id: ProfileId;
  readonly label: string;
  readonly env: Record<string, string>;
}[] = [
  { id: "default", label: "the default configuration", env: {} },
  { id: "slim", label: "GITLAB_TOOL_PROFILE=slim", env: { GITLAB_TOOL_PROFILE: "slim" } },
  { id: "micro", label: "GITLAB_TOOL_PROFILE=micro", env: { GITLAB_TOOL_PROFILE: "micro" } },
  {
    id: "readonly",
    label: "GITLAB_PERMISSION_MODE=readonly",
    env: { GITLAB_PERMISSION_MODE: "readonly" },
  },
  { id: "all", label: "GITLAB_TOOLSETS=all", env: { GITLAB_TOOLSETS: "all" } },
];

type JsonObject = Record<string, unknown>;

interface HandshakeCapture {
  readonly measurement: HandshakeMeasurement;
  readonly tools: JsonObject[];
}

/** Same isolation as test/tools-list-golden.test.ts: unset every exposure knob. */
function serverEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    GITLAB_PERSONAL_ACCESS_TOKEN: "test-token-tools-list-budget-0000",
    GITLAB_API_URL: "https://gitlab.example.com/api/v4",
    GITLAB_DISABLE_VERSION_CHECK: "true",
    LOG_FORMAT: "json",
    LOG_LEVEL: "error",
    GITLAB_TOOLSETS: "",
    GITLAB_TOOLS: "",
    GITLAB_TOOL_PROFILE: "",
    GITLAB_PERMISSION_MODE: "",
    GITLAB_DENIED_TOOLS_REGEX: "",
    GITLAB_TOOL_POLICY_HIDDEN: "",
    GITLAB_TOOL_POLICY_APPROVE: "",
    GITLAB_MCP_LIST_SUMMARY_DEFAULT: "",
    GITLAB_ENABLE_MCP_APPS: "",
    GITLAB_MCP_COMPACT_TOOLS: "",
    SSE: "false",
    STREAMABLE_HTTP: "false",
    REMOTE_AUTHORIZATION: "false",
    GITLAB_USE_OAUTH: "false",
    GITLAB_MCP_OAUTH: "false",
    ...overrides,
  };
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resultsSince(messages: readonly JSONRPCMessage[], start: number): JsonObject[] {
  return messages
    .slice(start)
    .filter(message => "id" in message && "result" in message)
    .map(message => ("result" in message && isJsonObject(message.result) ? message.result : {}));
}

/** Runs one client request and returns the raw result the server sent for it. */
async function rawResultOf(
  messages: readonly JSONRPCMessage[],
  method: string,
  request: () => Promise<unknown>
): Promise<JsonObject> {
  const start = messages.length;
  await request();
  const results = resultsSince(messages, start);
  assert.equal(
    results.length,
    1,
    `expected one raw ${method} result, captured ${results.length}. ` +
      "StdioTestClient onServerMessage no longer sees server messages."
  );
  const result = results[0];
  assert.equal(
    result.nextCursor,
    undefined,
    `${method} returned a nextCursor; the budget counts the first page only`
  );
  return result;
}

async function measureHandshake(
  overrides: Record<string, string>,
  countTokens: CountTokens
): Promise<HandshakeCapture> {
  const messages: JSONRPCMessage[] = [];
  const client = new StdioTestClient();
  await client.connect(SERVER_PATH, serverEnv(overrides), {
    onServerMessage: message => messages.push(message),
  });
  try {
    const initializeResults = resultsSince(messages, 0);
    assert.equal(
      initializeResults.length,
      1,
      `expected one raw initialize result, captured ${initializeResults.length}`
    );
    const initialize = initializeResults[0];
    assert.equal(
      typeof initialize.protocolVersion,
      "string",
      "initialize result has no protocolVersion"
    );
    assert.ok(isJsonObject(initialize.serverInfo), "initialize result has no serverInfo");

    const toolsList = await rawResultOf(messages, "tools/list", () => client.listTools());
    const resourcesList = await rawResultOf(messages, "resources/list", () =>
      client.listResources()
    );
    const resourceTemplatesList = await rawResultOf(messages, "resources/templates/list", () =>
      client.listResourceTemplates()
    );
    const promptsList = await rawResultOf(messages, "prompts/list", () => client.listPrompts());

    assert.ok(Array.isArray(toolsList.tools), "tools/list result has no tools array");
    const tools = toolsList.tools.filter(isJsonObject);
    const toolsListJson = JSON.stringify(toolsList);
    const instructions = typeof initialize.instructions === "string" ? initialize.instructions : "";

    return {
      tools,
      measurement: {
        toolCount: tools.length,
        toolsListBytes: Buffer.byteLength(toolsListJson, "utf8"),
        tokens: sumHandshakeTokens({
          initialize: countTokens(JSON.stringify(initialize)),
          instructions: countTokens(instructions),
          toolsList: countTokens(toolsListJson),
          resourcesList: countTokens(JSON.stringify(resourcesList)),
          resourceTemplatesList: countTokens(JSON.stringify(resourceTemplatesList)),
          promptsList: countTokens(JSON.stringify(promptsList)),
        }),
      },
    };
  } finally {
    await client.disconnect();
  }
}

function describeMeasurement(id: ProfileId, measurement: HandshakeMeasurement): string {
  const { tokens } = measurement;
  return (
    `${id}: ${measurement.toolCount} tools, tools/list ${measurement.toolsListBytes} bytes / ` +
    `${tokens.toolsList} tokens; initialize ${tokens.initialize} (instructions ` +
    `${tokens.instructions}), resources/list ${tokens.resourcesList}, ` +
    `resources/templates/list ${tokens.resourceTemplatesList}, prompts/list ` +
    `${tokens.promptsList}; handshake total ${tokens.total} cl100k tokens`
  );
}

function largestTools(tools: readonly JsonObject[], countTokens: CountTokens, count: number) {
  return tools
    .map(tool => ({ name: String(tool.name), tokens: countTokens(JSON.stringify(tool)) }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, count)
    .map(({ name, tokens }) => `  ${name}: ${tokens} tokens`)
    .join("\n");
}

/** Local calendar date, YYYY-MM-DD. */
function today(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

describe("When the stdio server sends its startup handshake", () => {
  const fixture = readBudgetFixture(FIXTURE_PATH);
  const measurements = new Map<ProfileId, HandshakeMeasurement>();
  let countTokens: CountTokens | undefined;

  before(async () => {
    assertUpdateAllowed();
    countTokens = await loadCl100kTokenizer();
  });

  after(() => {
    if (!isUpdateRequested() || countTokens === undefined) return;
    if (measurements.size !== PROFILE_IDS.length) {
      throw new Error(
        `measured ${measurements.size} of ${PROFILE_IDS.length} profiles; ` +
          `${FIXTURE_DISPLAY_PATH} was not updated`
      );
    }
    fs.writeFileSync(FIXTURE_PATH, formatFixture(withMeasured(fixture, measurements, today())));
  });

  function tokenizer(): CountTokens {
    assert.ok(countTokens, "cl100k_base tokenizer did not load");
    return countTokens;
  }

  it("should count tokens with the real cl100k_base tokenizer", () => {
    const count = tokenizer();
    for (const probe of TOKENIZER_PROBES) {
      assert.equal(count(probe.text), probe.tokens, `cl100k_base count for ${probe.text}`);
    }
  });

  it("should keep each ceiling between the recorded measurement and 1.25x it", () => {
    tokenizer();
    const problems = PROFILE_IDS.flatMap(id =>
      checkCeilingHeadroom(fixture.profiles[id]).map(problem => `${id}: ${problem}`)
    );
    assert.deepEqual(
      problems,
      [],
      `${FIXTURE_DISPLAY_PATH} ceilings do not match the recorded measurements. ` +
        `Run ${UPDATE_COMMAND}, then set each ceiling by hand with about 10-13% headroom.`
    );
  });

  for (const profile of PROFILES) {
    describe(`with ${profile.label}`, () => {
      it("should stay within the handshake token and tools/list byte budget", async t => {
        const count = tokenizer();
        const { measurement, tools } = await measureHandshake(profile.env, count);
        measurements.set(profile.id, measurement);
        t.diagnostic(describeMeasurement(profile.id, measurement));
        if (isUpdateRequested()) {
          t.diagnostic(
            `${profile.id}: recorded in ${FIXTURE_DISPLAY_PATH}. Ceilings are unchanged; ` +
              `with 12% headroom they would be toolsListTokens ` +
              `${suggestCeiling(measurement.tokens.toolsList, 100)}, totalTokens ` +
              `${suggestCeiling(measurement.tokens.total, 100)}, toolsListBytes ` +
              `${suggestCeiling(measurement.toolsListBytes, 500)}`
          );
        }

        assert.ok(
          tools.some(tool => tool.name === "discover_tools"),
          `${profile.id} tools/list should include discover_tools`
        );

        const budget = fixture.profiles[profile.id];
        const violations = checkBudget(measurement, budget.ceiling);
        assert.ok(
          violations.length === 0,
          `${profile.id} (${profile.label}) is over budget:\n` +
            violations.map(violation => `  - ${violation}`).join("\n") +
            `\n${describeMeasurement(profile.id, measurement)}\n` +
            `Largest tools:\n${largestTools(tools, count, 5)}\n` +
            "Trim descriptions or schemas first. For an intended change, run " +
            `${UPDATE_COMMAND} to record the numbers, then raise the ceiling in ` +
            `${FIXTURE_DISPLAY_PATH} by hand and give the reason in the PR. ` +
            "The update never changes ceilings."
        );

        const recorded = budget.measured.tokens.total;
        if (Math.abs(measurement.tokens.total - recorded) > recorded * 0.02) {
          t.diagnostic(
            `${profile.id}: total ${measurement.tokens.total} differs from the recorded ` +
              `${recorded} (${budget.measured.date}) by more than 2%. Run ${UPDATE_COMMAND} ` +
              "to refresh the recorded numbers."
          );
        }
      });
    });
  }
});
