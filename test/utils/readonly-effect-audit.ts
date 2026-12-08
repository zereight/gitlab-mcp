/**
 * Pure helpers for the read-only effect audit (test/readonly-effect-audit.test.ts).
 *
 * The audit judges a tool by the HTTP traffic its handler sends to GitLab, not by
 * the tool's classification. Everything here is deterministic and free of I/O so the
 * unit tests in test/utils/readonly-effect-audit.test.ts can feed it synthetic input.
 */
import { graphqlQueryContainsWriteOperation } from "../../utils/graphql-query.js";

// ---------------------------------------------------------------------------
// Fixture arguments
// ---------------------------------------------------------------------------

/** The subset of JSON Schema that tools/list input schemas use. */
export interface FixtureSchema {
  type?: string | string[];
  properties?: Record<string, FixtureSchema>;
  required?: string[];
  items?: FixtureSchema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: FixtureSchema[];
  oneOf?: FixtureSchema[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  format?: string;
  description?: string;
}

const FIXTURE_SHA = "0123456789abcdef0123456789abcdef01234567";

// Ordered: the first rule whose test matches the property name supplies the string.
const STRING_FIXTURES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|_)iid$/, "1"],
  [/(^|_)id$/, "123"],
  [/(^|_)sha$/, FIXTURE_SHA],
  [/(^|_)(ref|branch|branch_name|tag_name|from|to)$/, "main"],
  // An image name: download_attachment only reaches GitLab for images in readonly mode.
  [/(^|_)(filename|file_name)$/, "fixture.png"],
  [/(^|_)(path|file_path)$/, "fixture.txt"],
  // The only required string named `query` is execute_graphql's document.
  [/^query$/, "query { currentUser { id } }"],
];

const FORMAT_FIXTURES: Readonly<Record<string, string>> = {
  date: "2026-01-01",
  "date-time": "2026-01-01T00:00:00Z",
  email: "fixture@example.com",
  uri: "http://127.0.0.1/fixture",
};

function firstType(schema: FixtureSchema): string | undefined {
  if (Array.isArray(schema.type)) {
    return schema.type.find(type => type !== "null") ?? schema.type[0];
  }
  return schema.type;
}

// A property documented as a GraphQL global ID, e.g. "(e.g. 'gid://gitlab/Note/123')".
const GLOBAL_ID_EXAMPLE = /gid:\/\/gitlab\/([A-Za-z:]+)\//;

function stringFixture(name: string, schema: FixtureSchema): string {
  const globalIdType = GLOBAL_ID_EXAMPLE.exec(schema.description ?? "")?.[1];
  let value =
    (globalIdType !== undefined ? `gid://gitlab/${globalIdType}/123` : undefined) ??
    (schema.format !== undefined ? FORMAT_FIXTURES[schema.format] : undefined) ??
    STRING_FIXTURES.find(([pattern]) => pattern.test(name))?.[1] ??
    "fixture";
  if (schema.minLength !== undefined && value.length < schema.minLength) {
    value = value.padEnd(schema.minLength, "x");
  }
  if (schema.maxLength !== undefined && value.length > schema.maxLength) {
    value = value.slice(0, schema.maxLength);
  }
  return value;
}

function withinBounds(value: number, schema: FixtureSchema): boolean {
  return (
    (schema.minimum === undefined || value >= schema.minimum) &&
    (schema.exclusiveMinimum === undefined || value > schema.exclusiveMinimum) &&
    (schema.maximum === undefined || value <= schema.maximum) &&
    (schema.exclusiveMaximum === undefined || value < schema.exclusiveMaximum)
  );
}

function numberFixture(schema: FixtureSchema, integer: boolean): number {
  let value = 1;
  // In integer mode, move inclusive bounds to the nearest integer inside them.
  if (schema.minimum !== undefined && value < schema.minimum) {
    value = integer ? Math.ceil(schema.minimum) : schema.minimum;
  }
  if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
    value = Math.floor(schema.exclusiveMinimum) + 1;
  }
  if (schema.maximum !== undefined && value > schema.maximum) {
    value = integer ? Math.floor(schema.maximum) : schema.maximum;
  }
  if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
    value = Math.ceil(schema.exclusiveMaximum) - 1;
  }
  if (withinBounds(value, schema) && (!integer || Number.isInteger(value))) {
    return value;
  }
  if (integer) {
    // The bounds leave no usable integer after the steps above (for example an
    // inclusive minimum of 0.2 and an exclusive maximum of 0.8 both round away
    // from the interval). Clamp 1 into the integers the bounds allow, if any.
    let low = -Infinity;
    let high = Infinity;
    if (schema.minimum !== undefined) low = Math.max(low, Math.ceil(schema.minimum));
    if (schema.exclusiveMinimum !== undefined) {
      low = Math.max(low, Math.floor(schema.exclusiveMinimum) + 1);
    }
    if (schema.maximum !== undefined) high = Math.min(high, Math.floor(schema.maximum));
    if (schema.exclusiveMaximum !== undefined) {
      high = Math.min(high, Math.ceil(schema.exclusiveMaximum) - 1);
    }
    if (low <= high) {
      return Math.min(Math.max(1, low), high);
    }
    return value;
  }
  // The integer steps can leave a fractional interval such as (0, 1): take its midpoint.
  // Only reached with both a lower and an upper bound, so both ends are finite.
  const low = Math.max(schema.minimum ?? -Infinity, schema.exclusiveMinimum ?? -Infinity);
  const high = Math.min(schema.maximum ?? Infinity, schema.exclusiveMaximum ?? Infinity);
  return (low + high) / 2;
}

/**
 * A dummy value for one property. Enums take their first value, unions their first
 * non-null branch, booleans `false`, numbers 1 (clamped to the bounds), objects their
 * own required properties. Arrays get one generated item, not zero: an empty array of
 * usernames or file paths makes handlers return before they reach GitLab.
 */
export function buildFixtureValue(name: string, schema: FixtureSchema): unknown {
  if ("const" in schema) {
    return schema.const;
  }
  if (schema.enum !== undefined && schema.enum.length > 0) {
    return schema.enum[0];
  }
  const union = schema.anyOf ?? schema.oneOf;
  if (union !== undefined && union.length > 0) {
    const branch = union.find(option => firstType(option) !== "null") ?? union[0];
    return buildFixtureValue(name, branch);
  }
  switch (firstType(schema)) {
    case "boolean":
      return false;
    case "integer":
      return numberFixture(schema, true);
    case "number":
      return numberFixture(schema, false);
    case "array": {
      const count = Math.max(1, schema.minItems ?? 0);
      return Array.from({ length: count }, () => buildFixtureValue(name, schema.items ?? {}));
    }
    case "object":
      return buildFixtureArguments(schema);
    case "null":
      return null;
    default:
      return stringFixture(name, schema);
  }
}

/** Arguments holding only the schema's required properties, in sorted key order. */
export function buildFixtureArguments(schema: FixtureSchema): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const name of [...(schema.required ?? [])].sort()) {
    args[name] = buildFixtureValue(name, schema.properties?.[name] ?? {});
  }
  return args;
}

export interface FixtureVariant {
  readonly label: string;
  readonly args: Record<string, unknown>;
}

/**
 * Argument sets to try in order until one reaches GitLab: required properties only, then
 * required plus each optional property on its own (sorted), then required plus every
 * optional property. The later sets satisfy cross-field rules the schema cannot express,
 * such as "either merge_request_iid or source_branch" or "exactly one of project_id or
 * group_id".
 */
export function buildFixtureVariants(schema: FixtureSchema): FixtureVariant[] {
  const required = buildFixtureArguments(schema);
  const optional = Object.keys(schema.properties ?? {})
    .filter(name => !(name in required))
    .sort();
  const variants: FixtureVariant[] = [{ label: "required", args: required }];
  for (const name of optional) {
    variants.push({
      label: `required+${name}`,
      args: { ...required, [name]: buildFixtureValue(name, schema.properties?.[name] ?? {}) },
    });
  }
  if (optional.length > 1) {
    const all = { ...required };
    for (const name of optional) {
      all[name] = buildFixtureValue(name, schema.properties?.[name] ?? {});
    }
    variants.push({ label: "required+all-optional", args: all });
  }
  return variants;
}

// ---------------------------------------------------------------------------
// Request classification
// ---------------------------------------------------------------------------

export interface RecordedRequest {
  readonly method: string;
  /** Path without the query string, as received (percent-encoding kept). */
  readonly path: string;
  readonly query: string;
  readonly body: string;
}

/** A POST that reads. Matched by path; `check` can inspect the body as well. */
export interface ReadOnlyPostRule {
  readonly id: string;
  readonly path: RegExp;
  readonly reason: string;
  /** Returns a violation message when the body makes this POST a write. */
  readonly check?: (request: RecordedRequest) => string | undefined;
}

export type RequestVerdict =
  | { readonly kind: "read" }
  | { readonly kind: "allowlisted"; readonly ruleId: string }
  | { readonly kind: "violation"; readonly reason: string };

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** GraphQL endpoint of any instance prefix (`/api/graphql`, `/gitlab/api/graphql`). */
export const GRAPHQL_PATH = /\/api\/graphql$/;

const GRAPHQL_NAME = /[_A-Za-z][_0-9A-Za-z]*/y;

// Names and brackets of a GraphQL document, skipping comments and string literals.
function scanGraphQLTokens(document: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < document.length) {
    if (document[i] === "#") {
      while (i < document.length && document[i] !== "\n" && document[i] !== "\r") i++;
    } else if (document.startsWith('"""', i)) {
      i += 3;
      while (i < document.length && !document.startsWith('"""', i)) {
        i += document.startsWith('\\"""', i) ? 4 : 1;
      }
      i += 3;
    } else if (document[i] === '"') {
      i++;
      while (i < document.length && document[i] !== '"' && document[i] !== "\n") {
        i += document[i] === "\\" ? 2 : 1;
      }
      i++;
    } else {
      GRAPHQL_NAME.lastIndex = i;
      const name = GRAPHQL_NAME.exec(document)?.[0];
      if (name !== undefined) {
        tokens.push(name);
        i += name.length;
      } else {
        if ("{}()".includes(document[i])) tokens.push(document[i]);
        i++;
      }
    }
  }
  return tokens;
}

// Returns the word that opens each top-level definition ("{" for a shorthand query).
// Kept separate from utils/graphql-query.ts on purpose: execute_graphql's own guard
// uses that parser, so checking its traffic with only that parser would be circular.
export function topLevelGraphQLKeywords(document: string): string[] {
  const keywords: string[] = [];
  let depth = 0;
  let expectDefinition = true;
  for (const token of scanGraphQLTokens(document)) {
    if (token === "{" || token === "(") {
      if (depth === 0 && token === "{" && expectDefinition) {
        keywords.push("{");
      }
      depth++;
      expectDefinition = false;
    } else if (token === "}" || token === ")") {
      depth--;
      if (depth === 0 && token === "}") {
        expectDefinition = true;
      }
    } else if (depth === 0 && expectDefinition) {
      keywords.push(token);
      expectDefinition = false;
    }
  }
  return keywords;
}

/** Returns why a GraphQL request body is not a read, or undefined when every operation is a query. */
export function graphqlBodyViolation(body: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "GraphQL body is not JSON";
  }
  const operations = Array.isArray(parsed) ? parsed : [parsed];
  if (operations.length === 0) {
    return "GraphQL body has no operation";
  }
  for (const operation of operations) {
    const document = (operation as { query?: unknown } | null)?.query;
    if (typeof document !== "string") {
      return "GraphQL body has no query string";
    }
    // The independent scan runs first so each layer has its own verdict to test; the repo
    // parser then rejects what the scan cannot judge, such as an unbalanced document.
    const keywords = topLevelGraphQLKeywords(document);
    const writes = keywords.filter(
      keyword => keyword !== "{" && keyword !== "query" && keyword !== "fragment"
    );
    if (writes.length > 0) {
      return `GraphQL document has a top-level ${writes.join(", ")} definition`;
    }
    // Like an empty batch above: an empty or fragment-only document runs nothing, so it
    // must not count as a read (or as a hit on the graphql-query rule).
    if (!keywords.some(keyword => keyword === "{" || keyword === "query")) {
      return "GraphQL document has no query operation";
    }
    if (graphqlQueryContainsWriteOperation(document)) {
      return "GraphQL document contains a mutation or subscription, or cannot be parsed";
    }
  }
  return undefined;
}

export function classifyRequest(
  request: RecordedRequest,
  rules: readonly ReadOnlyPostRule[]
): RequestVerdict {
  const method = request.method.toUpperCase();
  if (READ_METHODS.has(method)) {
    return { kind: "read" };
  }
  if (method !== "POST") {
    return { kind: "violation", reason: `${method} is a write method` };
  }
  const rule = rules.find(candidate => candidate.path.test(request.path));
  if (rule === undefined) {
    return { kind: "violation", reason: "POST to a path no read-only rule covers" };
  }
  const bodyViolation = rule.check?.(request);
  if (bodyViolation !== undefined) {
    return { kind: "violation", reason: bodyViolation };
  }
  return { kind: "allowlisted", ruleId: rule.id };
}

export interface TrafficViolation {
  readonly tool: string;
  readonly method: string;
  readonly path: string;
  readonly reason: string;
  /** The request the classifier rejected, so a report shows its query and body. */
  readonly request: RecordedRequest;
}

export function formatViolation(violation: TrafficViolation): string {
  return `${violation.tool}: ${violation.method} ${violation.path} (${violation.reason})`;
}

/** Splits one tool's traffic into rule hits and violations. */
export function auditToolTraffic(
  tool: string,
  requests: readonly RecordedRequest[],
  rules: readonly ReadOnlyPostRule[]
): { violations: TrafficViolation[]; ruleHits: string[] } {
  const violations: TrafficViolation[] = [];
  const ruleHits: string[] = [];
  for (const request of requests) {
    const verdict = classifyRequest(request, rules);
    if (verdict.kind === "violation") {
      violations.push({
        tool,
        method: request.method,
        path: request.path,
        reason: verdict.reason,
        request,
      });
    } else if (verdict.kind === "allowlisted") {
      ruleHits.push(verdict.ruleId);
    }
  }
  return { violations, ruleHits };
}

/** Throws an error naming tool, method, and path for every request that is not a read. */
export function assertToolTrafficIsReadOnly(
  tool: string,
  requests: readonly RecordedRequest[],
  rules: readonly ReadOnlyPostRule[]
): void {
  const { violations } = auditToolTraffic(tool, requests, rules);
  if (violations.length > 0) {
    throw new Error(
      `read-only tool sent write traffic to GitLab:\n${violations.map(formatViolation).join("\n")}`
    );
  }
}

/** A recorded read-only bypass that is not fixed yet, kept so the suite can report it. */
export interface KnownViolation {
  readonly tool: string;
  readonly method: string;
  readonly path: RegExp;
  /** Why this request is a write. */
  readonly why: string;
  /** What would make the tool read-only, or move it out of the read-only set. */
  readonly fix: string;
}

export function matchesKnown(violation: TrafficViolation, known: KnownViolation): boolean {
  return (
    violation.tool === known.tool &&
    violation.method.toUpperCase() === known.method.toUpperCase() &&
    known.path.test(violation.path)
  );
}

/**
 * Splits observed violations into those a table entry covers and new ones, and returns the
 * entries no observed violation matches (stale: fixed, renamed, or never real).
 */
export function reconcileKnownViolations(
  observed: readonly TrafficViolation[],
  table: readonly KnownViolation[]
): { known: TrafficViolation[]; unexpected: TrafficViolation[]; stale: KnownViolation[] } {
  const known = observed.filter(violation => table.some(entry => matchesKnown(violation, entry)));
  const unexpected = observed.filter(
    violation => !table.some(entry => matchesKnown(violation, entry))
  );
  const stale = table.filter(entry => !observed.some(violation => matchesKnown(violation, entry)));
  return { known, unexpected, stale };
}

/** Ids of rules that no recorded request matched. */
export function unusedRuleIds(
  rules: readonly ReadOnlyPostRule[],
  hits: Iterable<string>
): string[] {
  const hit = new Set(hits);
  return rules.map(rule => rule.id).filter(id => !hit.has(id));
}

// ---------------------------------------------------------------------------
// Tool-name verb heuristic
// ---------------------------------------------------------------------------

/** Leading verbs that name a write. A listed read-only tool must not start with one. */
export const WRITE_VERBS: ReadonlySet<string> = new Set([
  "add",
  "approve",
  "archive",
  "assign",
  "bulk",
  "cancel",
  "close",
  "confirm",
  "convert",
  "create",
  "delete",
  "disable",
  "dismiss",
  "edit",
  "enable",
  "erase",
  "fork",
  "import",
  "mark",
  "merge",
  "move",
  "play",
  "promote",
  "protect",
  "publish",
  "purge",
  "push",
  "rebase",
  "remove",
  "rename",
  "reopen",
  "reorder",
  "replace",
  "resolve",
  "restore",
  "retry",
  "revoke",
  "run",
  "set",
  "share",
  "start",
  "stop",
  "subscribe",
  "take",
  "transfer",
  "trigger",
  "unapprove",
  "unarchive",
  "unassign",
  "unprotect",
  "unsubscribe",
  "update",
  "upload",
]);

export function leadingVerb(toolName: string): string {
  return toolName.split("_")[0];
}

/** Tool names whose leading word is a write verb. */
export function namesWithWriteVerb(toolNames: Iterable<string>): string[] {
  return [...toolNames].filter(name => WRITE_VERBS.has(leadingVerb(name))).sort();
}
