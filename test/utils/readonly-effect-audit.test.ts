import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GRAPHQL_PATH,
  assertToolTrafficIsReadOnly,
  auditToolTraffic,
  buildFixtureArguments,
  buildFixtureValue,
  buildFixtureVariants,
  classifyRequest,
  graphqlBodyViolation,
  namesWithWriteVerb,
  reconcileKnownViolations,
  topLevelGraphQLKeywords,
  unusedRuleIds,
  type FixtureSchema,
  type KnownViolation,
  type ReadOnlyPostRule,
  type RecordedRequest,
  type TrafficViolation,
} from "./readonly-effect-audit.js";

const RULES: ReadOnlyPostRule[] = [
  {
    id: "graphql-query",
    path: GRAPHQL_PATH,
    reason: "queries only",
    check: request => graphqlBodyViolation(request.body),
  },
  { id: "ci-lint", path: /\/ci\/lint$/, reason: "validates without saving" },
];

function request(method: string, path: string, body = ""): RecordedRequest {
  return { method, path, query: "", body };
}

function graphql(document: string): RecordedRequest {
  return request("POST", "/api/graphql", JSON.stringify({ query: document }));
}

describe("When fixture arguments are generated from an input schema", () => {
  const schema: FixtureSchema = {
    type: "object",
    properties: {
      project_id: { type: "string" },
      merge_request_iid: { type: "string" },
      commit_sha: { type: "string" },
      ref: { type: "string" },
      file_path: { type: "string" },
      filename: { type: "string" },
      state: { type: "string", enum: ["opened", "closed"] },
      per_page: { type: "number", minimum: 20, maximum: 100 },
      page: { type: "integer", exclusiveMinimum: 4 },
      confidential: { type: "boolean" },
      usernames: { type: "array", items: { type: "string" } },
      labels: { type: "array", items: { type: "string" }, minItems: 2 },
      created_after: { type: "string", format: "date-time" },
      note_id: { type: "string", description: "Global ID (e.g. 'gid://gitlab/Note/7')" },
      code: { type: "string", minLength: 12 },
      search: { anyOf: [{ type: "null" }, { type: "number", maximum: 0 }] },
      kind: { const: "fixed" },
      position: {
        type: "object",
        properties: { base_sha: { type: "string" }, old_line: { type: "number" } },
        required: ["base_sha"],
      },
      optional_flag: { type: "boolean" },
    },
    required: [
      "usernames",
      "project_id",
      "merge_request_iid",
      "commit_sha",
      "ref",
      "file_path",
      "filename",
      "state",
      "per_page",
      "page",
      "confidential",
      "labels",
      "created_after",
      "note_id",
      "code",
      "search",
      "kind",
      "position",
    ],
  };

  it("should derive each value from the property name and schema", () => {
    assert.deepEqual(buildFixtureArguments(schema), {
      code: "fixturexxxxx",
      commit_sha: "0123456789abcdef0123456789abcdef01234567",
      confidential: false,
      created_after: "2026-01-01T00:00:00Z",
      file_path: "fixture.txt",
      filename: "fixture.png",
      kind: "fixed",
      labels: ["fixture", "fixture"],
      merge_request_iid: "1",
      note_id: "gid://gitlab/Note/123",
      page: 5,
      per_page: 20,
      position: { base_sha: "0123456789abcdef0123456789abcdef01234567" },
      project_id: "123",
      ref: "main",
      search: 0,
      state: "opened",
      usernames: ["fixture"],
    });
  });

  it("should emit keys in sorted order so runs are reproducible", () => {
    const keys = Object.keys(buildFixtureArguments(schema));
    assert.deepEqual(keys, [...keys].sort());
    assert.deepEqual(buildFixtureArguments(schema), buildFixtureArguments(schema));
  });

  it("should truncate to maxLength and clamp to an exclusive maximum", () => {
    assert.equal(buildFixtureValue("title", { type: "string", maxLength: 3 }), "fix");
    assert.equal(buildFixtureValue("limit", { type: "number", exclusiveMaximum: 1 }), 0);
    assert.equal(buildFixtureValue("anything", {}), "fixture");
    assert.equal(buildFixtureValue("nullable", { type: ["null", "integer"] }), 1);
  });

  it("should pick a number inside a fractional interval and keep integers on integer steps", () => {
    const fraction = { exclusiveMinimum: 0, exclusiveMaximum: 1 };
    assert.equal(buildFixtureValue("ratio", { type: "number", ...fraction }), 0.5);
    const mixed = { minimum: 0.25, exclusiveMaximum: 0.75 };
    assert.equal(buildFixtureValue("ratio", { type: "number", ...mixed }), 0.5);
    assert.equal(buildFixtureValue("page", { type: "integer", exclusiveMinimum: 4 }), 5);
    assert.equal(buildFixtureValue("page", { type: "number", exclusiveMinimum: 4 }), 5);
  });

  it("should keep an integer fixture integral when an inclusive bound is fractional", () => {
    assert.equal(buildFixtureValue("page", { type: "integer", minimum: 1.5, maximum: 3 }), 2);
    assert.equal(buildFixtureValue("page", { type: "integer", minimum: -3, maximum: -1.5 }), -2);
    assert.equal(buildFixtureValue("limit", { type: "integer", maximum: 0.5 }), 0);
    assert.equal(buildFixtureValue("ratio", { type: "number", minimum: 1.5, maximum: 3 }), 1.5);
  });

  it("should try required, then each optional property, then all optional properties", () => {
    const variants = buildFixtureVariants({
      type: "object",
      properties: {
        project_id: { type: "string" },
        source_branch: { type: "string" },
        merge_request_iid: { type: "string" },
      },
      required: ["project_id"],
    });

    assert.deepEqual(
      variants.map(variant => [variant.label, variant.args]),
      [
        ["required", { project_id: "123" }],
        ["required+merge_request_iid", { project_id: "123", merge_request_iid: "1" }],
        ["required+source_branch", { project_id: "123", source_branch: "main" }],
        [
          "required+all-optional",
          { project_id: "123", merge_request_iid: "1", source_branch: "main" },
        ],
      ]
    );
  });

  it("should not add an all-optional variant when only one property is optional", () => {
    const variants = buildFixtureVariants({
      type: "object",
      properties: { project_id: { type: "string" }, ref: { type: "string" } },
      required: ["project_id"],
    });

    assert.deepEqual(
      variants.map(variant => variant.label),
      ["required", "required+ref"]
    );
  });
});

describe("When recorded GitLab requests are classified", () => {
  describe("with read methods", () => {
    it("should treat GET, HEAD and OPTIONS as reads", () => {
      for (const method of ["GET", "HEAD", "OPTIONS", "get"]) {
        assert.deepEqual(classifyRequest(request(method, "/api/v4/projects/1"), RULES), {
          kind: "read",
        });
      }
    });
  });

  describe("with write methods", () => {
    it("should flag PUT, PATCH and DELETE whatever the path", () => {
      for (const method of ["PUT", "PATCH", "DELETE"]) {
        assert.deepEqual(classifyRequest(request(method, "/api/v4/projects/1"), RULES), {
          kind: "violation",
          reason: `${method} is a write method`,
        });
      }
    });

    it("should flag a PUT even on a path an allowlist rule covers", () => {
      assert.equal(classifyRequest(request("PUT", "/api/graphql"), RULES).kind, "violation");
    });

    it("should flag a POST to a path no rule covers", () => {
      assert.deepEqual(classifyRequest(request("POST", "/api/v4/projects/1/issues"), RULES), {
        kind: "violation",
        reason: "POST to a path no read-only rule covers",
      });
    });

    it("should allowlist a POST that a rule covers", () => {
      assert.deepEqual(classifyRequest(request("POST", "/api/v4/projects/1/ci/lint"), RULES), {
        kind: "allowlisted",
        ruleId: "ci-lint",
      });
    });
  });

  describe("with GraphQL POSTs", () => {
    it("should allowlist explicit, shorthand, fragment and batched queries", () => {
      for (const body of [
        JSON.stringify({ query: "query { currentUser { id } }" }),
        JSON.stringify({ query: "{ currentUser { id } }" }),
        JSON.stringify({ query: "query { ...F } fragment F on Query { currentUser { id } }" }),
        JSON.stringify([{ query: "{ a }" }, { query: "query B { b }" }]),
      ]) {
        assert.deepEqual(classifyRequest(request("POST", "/api/graphql", body), RULES), {
          kind: "allowlisted",
          ruleId: "graphql-query",
        });
      }
    });

    const writeDocuments = [
      'mutation { createNote(input: { body: "x" }) { note { id } } }',
      "subscription { issueUpdated { id } }",
      "query { a } mutation { b }",
      "{ a } mutation { b }",
      "# query { a }\nmutation { b }",
    ];

    it("should flag a mutation, a subscription and a query followed by a mutation", () => {
      for (const document of writeDocuments) {
        assert.equal(classifyRequest(graphql(document), RULES).kind, "violation", document);
      }
    });

    it("should flag the same documents by the keyword scan alone", () => {
      // The second layer must stand on its own, not only repeat utils/graphql-query.ts.
      for (const document of writeDocuments) {
        const keywords = topLevelGraphQLKeywords(document);
        assert.ok(
          keywords.some(keyword => keyword === "mutation" || keyword === "subscription"),
          `${document} -> ${keywords.join(", ")}`
        );
      }
    });

    it("should flag a mutation hidden in a batch", () => {
      const body = JSON.stringify([{ query: "{ a }" }, { query: "mutation { b }" }]);
      assert.equal(classifyRequest(request("POST", "/api/graphql", body), RULES).kind, "violation");
    });

    it("should flag bodies it cannot read, naming the layer that caught each", () => {
      for (const [body, reason] of [
        ["not json", "GraphQL body is not JSON"],
        ["[]", "GraphQL body has no operation"],
        ['{"query":1}', "GraphQL body has no query string"],
        ["null", "GraphQL body has no query string"],
        // A document with no operation runs nothing, so it is not a read either.
        ['{"query":""}', "GraphQL document has no query operation"],
        ['{"query":"  # query { a }\\n"}', "GraphQL document has no query operation"],
        ['{"query":"fragment F on Query { a }"}', "GraphQL document has no query operation"],
        // The keyword scan judges a document by its top-level words, even a broken one.
        ['{"query":"mutation {"}', "GraphQL document has a top-level mutation definition"],
        ['{"query":"please create a note"}', "GraphQL document has a top-level please definition"],
        // An unbalanced query passes the scan; the repo parser fails closed on it.
        [
          '{"query":"{ a"}',
          "GraphQL document contains a mutation or subscription, or cannot be parsed",
        ],
      ]) {
        assert.deepEqual(classifyRequest(request("POST", "/api/graphql", body), RULES), {
          kind: "violation",
          reason,
        });
      }
    });
  });
});

describe("When top-level GraphQL keywords are scanned", () => {
  it("should return the opening word of each definition", () => {
    assert.deepEqual(
      topLevelGraphQLKeywords("query Q($a: ID) { a(id: $a) { b } } mutation { c }"),
      ["query", "mutation"]
    );
    assert.deepEqual(topLevelGraphQLKeywords("{ a { mutation } }"), ["{"]);
  });

  it("should ignore keywords inside comments and strings", () => {
    assert.deepEqual(
      topLevelGraphQLKeywords(
        '# mutation {\n{ a(s: "} mutation {", t: """ } mutation \\""" { """) { b } }'
      ),
      ["{"]
    );
  });

  it("should find a mutation the comment hides from a naive reader", () => {
    assert.deepEqual(topLevelGraphQLKeywords("# query { a }\nmutation { b }"), ["mutation"]);
  });
});

describe("When a tool's traffic is audited", () => {
  const traffic = [
    request("GET", "/api/v4/projects/1"),
    graphql("query { a }"),
    request("PUT", "/api/v4/projects/1/issues/2"),
    graphql("mutation { createIssue { id } }"),
  ];

  it("should report each violation with the tool, method, path and reason", () => {
    assert.throws(
      () => assertToolTrafficIsReadOnly("get_issue", traffic, RULES),
      (error: Error) => {
        assert.equal(
          error.message,
          [
            "read-only tool sent write traffic to GitLab:",
            "get_issue: PUT /api/v4/projects/1/issues/2 (PUT is a write method)",
            "get_issue: POST /api/graphql (GraphQL document has a top-level mutation definition)",
          ].join("\n")
        );
        return true;
      }
    );
  });

  it("should pass reads and allowlisted POSTs, and count rule hits", () => {
    assert.doesNotThrow(() => assertToolTrafficIsReadOnly("get_issue", traffic.slice(0, 2), RULES));
    assert.deepEqual(auditToolTraffic("get_issue", traffic.slice(0, 2), RULES), {
      violations: [],
      ruleHits: ["graphql-query"],
    });
  });

  it("should attach the rejected request itself, not another one to the same path", () => {
    const query = graphql("query { a }");
    const mutation = graphql("mutation { b }");
    const { violations } = auditToolTraffic("get_issue", [query, mutation], RULES);

    assert.equal(violations.length, 1);
    assert.equal(violations[0].request, mutation);
  });

  it("should name rules no request hit", () => {
    assert.deepEqual(unusedRuleIds(RULES, ["graphql-query"]), ["ci-lint"]);
    assert.deepEqual(unusedRuleIds(RULES, ["graphql-query", "ci-lint"]), []);
  });
});

describe("When observed violations are reconciled with KNOWN_VIOLATIONS", () => {
  const putIssue: TrafficViolation = {
    tool: "get_issue",
    method: "PUT",
    path: "/api/v4/projects/1/issues/2",
    reason: "PUT is a write method",
    request: request("PUT", "/api/v4/projects/1/issues/2"),
  };
  const deleteBranch: TrafficViolation = {
    tool: "list_branches",
    method: "DELETE",
    path: "/api/v4/projects/1/repository/branches/main",
    reason: "DELETE is a write method",
    request: request("DELETE", "/api/v4/projects/1/repository/branches/main"),
  };
  const table: KnownViolation[] = [
    { tool: "get_issue", method: "put", path: /\/issues\/\d+$/, why: "w", fix: "f" },
    { tool: "get_job", method: "POST", path: /\/retry$/, why: "w", fix: "f" },
  ];

  it("should split known from unexpected violations and return stale entries", () => {
    assert.deepEqual(reconcileKnownViolations([putIssue, deleteBranch], table), {
      known: [putIssue],
      unexpected: [deleteBranch],
      stale: [table[1]],
    });
  });

  it("should not let an entry cover a different method or path of the same tool", () => {
    const postIssue = { ...putIssue, method: "POST" };
    const putNotes = { ...putIssue, path: "/api/v4/projects/1/issues/2/notes" };
    const result = reconcileKnownViolations([postIssue, putNotes], table);

    assert.deepEqual(result.unexpected, [postIssue, putNotes]);
    assert.deepEqual(result.stale, table);
  });
});

describe("When tool names are checked for write verbs", () => {
  it("should return names whose first word is a write verb, sorted", () => {
    assert.deepEqual(
      namesWithWriteVerb([
        "update_issue",
        "get_issue",
        "create_note",
        "list_merge_requests",
        "mergeable_check",
      ]),
      ["create_note", "update_issue"]
    );
  });
});
