import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALREADY_EXISTS_HINT,
  appendRecoveryHint,
  BRANCH_NOT_FOUND_HINT,
  COMMIT_NOT_FOUND_HINT,
  FILE_NOT_FOUND_HINT,
  GROUP_NOT_FOUND_HINT,
  hasRecoveryHint,
  LABEL_NOT_FOUND_HINT,
  PROJECT_ID_NOT_FOUND_HINT,
  PROJECT_NOT_FOUND_HINT,
  recoveryHintFor,
  TAG_NOT_FOUND_HINT,
  VARIABLE_NOT_FOUND_HINT,
  WIKI_PAGE_NOT_FOUND_HINT,
  withRecoveryHint,
} from "../../utils/error-hints.js";

describe("When a GitLab tool error is returned", () => {
  describe("with a 401 unauthorized body", () => {
    it("should tell the caller to set a token or run auth", () => {
      const hint = recoveryHintFor("GitLab API error: 401 Unauthorized");

      assert.match(String(hint), /GITLAB_PERSONAL_ACCESS_TOKEN/);
      assert.match(String(hint), /auth/);
    });
  });

  describe("with a 403 forbidden body", () => {
    it("should tell the caller to check scopes and permission mode", () => {
      const hint = recoveryHintFor("GitLab API error: 403 Forbidden\ninsufficient_scope");

      assert.match(String(hint), /GITLAB_PERMISSION_MODE|read_user/);
    });
  });

  describe("with a 404 not found body", () => {
    it("should tell the caller to check project_id encoding and the iid", () => {
      const hint = recoveryHintFor("GitLab API error: 404 Not Found");

      assert.match(String(hint), /group%2Fproject/);
      assert.match(String(hint), /iid/);
    });

    it("should use the project_id hint constant", () => {
      assert.equal(recoveryHintFor("GitLab API error: 404 Not Found"), PROJECT_ID_NOT_FOUND_HINT);
      assert.match(PROJECT_ID_NOT_FOUND_HINT, /project_id/);
      assert.doesNotMatch(PROJECT_ID_NOT_FOUND_HINT, /group_id/);
    });
  });

  describe("with a 404 body that names a missing group", () => {
    const message = 'GitLab API error: 404 Not Found\n{"message":"404 Group Not Found"}';

    it("should name group_id and not project_id", () => {
      const hint = String(recoveryHintFor(message));

      assert.match(hint, /group_id/);
      assert.doesNotMatch(hint, /project_id/);
      assert.equal(hint, GROUP_NOT_FOUND_HINT);
    });

    it("should append the group hint at the tool-call boundary", () => {
      assert.equal(appendRecoveryHint(message), `${message}\nNext: ${GROUP_NOT_FOUND_HINT}`);
    });
  });

  describe("with a 404 body that names a missing project", () => {
    const message = 'GitLab API error: 404 Not Found\n{"message":"404 Project Not Found"}';

    it("should name project_id and the token read check, not the iid", () => {
      const hint = String(recoveryHintFor(message));

      assert.equal(hint, PROJECT_NOT_FOUND_HINT);
      assert.match(hint, /project_id/);
      assert.match(hint, /token can read the project/);
      assert.doesNotMatch(hint, /iid/);
    });

    it("should append the project hint at the tool-call boundary", () => {
      assert.equal(appendRecoveryHint(message), `${message}\nNext: ${PROJECT_NOT_FOUND_HINT}`);
    });
  });

  describe("with a toolset-missing message", () => {
    it("should tell the caller to use discover_tools or GITLAB_TOOLSETS", () => {
      const hint = recoveryHintFor(
        'Tool "list_pipelines" is not available on this server. It belongs to the "pipelines" toolset, which is not enabled: call discover_tools with category "pipelines" or add "pipelines" to GITLAB_TOOLSETS.'
      );

      assert.match(String(hint), /discover_tools/);
      assert.match(String(hint), /GITLAB_TOOLSETS/);
    });
  });

  describe("with a slim-exclusion message", () => {
    it("should not suggest discover_tools", () => {
      const message =
        'Tool "list_labels" is not available on this server. The slim tool profile excludes it. Add "list_labels" to GITLAB_TOOLS, set GITLAB_TOOL_PROFILE=full, or add "labels" to GITLAB_TOOLSETS (setting GITLAB_TOOLSETS disables the slim profile).';

      assert.equal(recoveryHintFor(message), undefined);
      assert.equal(appendRecoveryHint(message), message);
      assert.equal(message.includes("discover_tools"), false);
    });
  });

  describe("with a message that already has a Next line", () => {
    it("should not append a second hint", () => {
      const first = appendRecoveryHint("GitLab API error: 404 Not Found");
      const second = appendRecoveryHint(first);

      assert.equal(second, first);
      assert.equal(second.split("\nNext: ").length, 2);
    });
  });

  describe("with an access-denied note that says was not found", () => {
    it("should leave the precise denial unchanged", () => {
      const message =
        "Access denied: Note gid://gitlab/Note/9001 was not found on work item #1 in group/allowed";

      assert.equal(recoveryHintFor(message), undefined);
      assert.equal(appendRecoveryHint(message), message);
    });
  });

  describe("with an unrelated 500 body", () => {
    it("should leave the message unchanged", () => {
      const message = "GitLab API error: 500 Internal Server Error";

      assert.equal(appendRecoveryHint(message), message);
    });
  });
});

describe("When a tool error names its own hint", () => {
  describe("with a message that has no Next line", () => {
    it("should keep the message as a prefix and add the hint on a Next line", () => {
      const message = "Group not found: my-group";
      const hinted = withRecoveryHint(message, "check group_id.");

      assert.equal(hinted, "Group not found: my-group\nNext: check group_id.");
      assert.ok(hinted.startsWith(message));
      assert.equal(hasRecoveryHint(hinted), true);
    });
  });

  describe("with a message that already has a Next line", () => {
    it("should not add a second hint", () => {
      const first = withRecoveryHint("Vulnerability not found: 7", "check vulnerability_id.");
      const second = withRecoveryHint(first, "another hint.");

      assert.equal(second, first);
      assert.equal(second.split("\nNext: ").length, 2);
    });
  });

  describe("when the tool-call boundary appends its generic hint afterwards", () => {
    it("should keep the site hint and not add the generic one", () => {
      // "not found" with a 404-like id would otherwise pick up the generic project_id hint.
      const hinted = withRecoveryHint("Project not found or not accessible: 404", "site hint.");

      assert.equal(appendRecoveryHint(hinted), hinted);
      assert.equal(hinted.split("\nNext: ").length, 2);
      assert.ok(hinted.endsWith("\nNext: site hint."));
    });
  });
});

describe("When a GitLab create call names a resource that already exists", () => {
  describe("with a 409 label body", () => {
    it("should point the caller at the lookup tool instead of a second create", () => {
      const message = 'GitLab API error: 409 Conflict\n{"message":"Label already exists"}';

      assert.equal(recoveryHintFor(message), ALREADY_EXISTS_HINT);
      assert.equal(appendRecoveryHint(message), `${message}\nNext: ${ALREADY_EXISTS_HINT}`);
    });
  });

  describe("with a 400 branch body", () => {
    it("should add the hint, since GitLab answers an existing branch with 400", () => {
      const message = 'GitLab API error: 400 Bad Request\n{"message":"Branch already exists"}';

      assert.equal(recoveryHintFor(message), ALREADY_EXISTS_HINT);
    });
  });

  describe("with a 422 has-already-been-taken body", () => {
    it("should add the hint", () => {
      const message =
        'GitLab API error: 422 Unprocessable Entity\n{"message":{"name":["has already been taken"]}}';

      assert.equal(recoveryHintFor(message), ALREADY_EXISTS_HINT);
    });
  });

  describe("with a 409 merge request body that quotes an IID of 401 or 403", () => {
    it("should add the duplicate hint, not the token or scope hint", () => {
      for (const iid of ["!401", "!403"]) {
        const message = `GitLab API error: 409 Conflict\n{"message":["Another open merge request already exists for this source branch: ${iid}"]}`;

        assert.equal(recoveryHintFor(message), ALREADY_EXISTS_HINT, iid);
      }
    });

    it("should keep the token hint for a genuine 401 that carries the same phrase", () => {
      const message =
        'GitLab API error: 401 Unauthorized\n{"message":"Another open merge request already exists"}';

      assert.match(String(recoveryHintFor(message)), /GITLAB_PERSONAL_ACCESS_TOKEN/);
    });
  });

  describe("with a 409 conflict that is not a duplicate", () => {
    it("should leave the message unchanged", () => {
      const message =
        'GitLab API error: 409 Conflict\n{"message":"Merge request is in a conflicted state"}';

      assert.equal(recoveryHintFor(message), undefined);
      assert.equal(appendRecoveryHint(message), message);
    });
  });

  describe("with an already-exists phrase in a 500 body", () => {
    it("should leave the message unchanged, because only the create statuses get the hint", () => {
      const message = 'GitLab API error: 500 Internal Server Error\n{"message":"already exists"}';

      assert.equal(recoveryHintFor(message), undefined);
    });
  });

  describe("with a local file collision message", () => {
    it("should not add a GitLab lookup hint to a non-GitLab error", () => {
      const message =
        "/tmp/report.md already exists. Choose another path or remove the file first.";

      assert.equal(recoveryHintFor(message), undefined);
    });
  });
});

describe("When a GitLab lookup by branch, commit, file, or tag name is not found", () => {
  const cases = [
    { body: "404 Branch Not Found", hint: BRANCH_NOT_FOUND_HINT, lister: "list_branches" },
    { body: "404 Commit Not Found", hint: COMMIT_NOT_FOUND_HINT, lister: "list_commits" },
    { body: "404 File Not Found", hint: FILE_NOT_FOUND_HINT, lister: "get_repository_tree" },
    { body: "404 Tag Not Found", hint: TAG_NOT_FOUND_HINT, lister: "list_tags" },
  ];

  for (const { body, hint, lister } of cases) {
    it(`should name the lookup and ${lister} for a ${body} body, not project_id or the iid`, () => {
      const message = `GitLab API error: 404 Not Found\n{"message":"${body}"}`;

      assert.equal(recoveryHintFor(message), hint);
      assert.match(hint, new RegExp(lister));
      assert.doesNotMatch(hint, /project_id|resource iid/);
      assert.equal(appendRecoveryHint(message), `${message}\nNext: ${hint}`);
    });
  }

  it("should keep the generic hint for a 404 body that names no resource", () => {
    assert.equal(
      recoveryHintFor('GitLab API error: 404 Not Found\n{"message":"404 Not found"}'),
      PROJECT_ID_NOT_FOUND_HINT
    );
  });

  it("should keep the generic hint for a 404 on a merge request, which has an iid", () => {
    assert.equal(
      recoveryHintFor('GitLab API error: 404 Not Found\n{"message":"404 Merge Request Not Found"}'),
      PROJECT_ID_NOT_FOUND_HINT
    );
  });

  it("should leave a message that already has a Next line unchanged", () => {
    const message = `GitLab API error: 404 Not Found\n{"message":"404 Branch Not Found"}\nNext: ${BRANCH_NOT_FOUND_HINT}`;

    assert.equal(appendRecoveryHint(message), message);
  });
});

describe("When a GitLab lookup by label, wiki slug, or variable key is not found", () => {
  const cases = [
    {
      body: "404 Label Not Found",
      hint: LABEL_NOT_FOUND_HINT,
      argument: "label_id",
      lister: "list_labels",
    },
    {
      body: "404 Wiki Page Not Found",
      hint: WIKI_PAGE_NOT_FOUND_HINT,
      argument: "slug",
      lister: "list_wiki_pages",
    },
    {
      body: "404 Variable Not Found",
      hint: VARIABLE_NOT_FOUND_HINT,
      argument: "key",
      lister: "list_project_variables",
    },
    {
      body: "404 GroupVariable Not Found",
      hint: VARIABLE_NOT_FOUND_HINT,
      argument: "key",
      lister: "list_group_variables",
    },
  ];

  for (const { body, hint, argument, lister } of cases) {
    it(`should name ${argument} and ${lister} for a ${body} body, not project_id or the iid`, () => {
      const message = `GitLab API error: 404 Not Found\n{"message":"${body}"}`;

      assert.equal(recoveryHintFor(message), hint);
      assert.match(hint, new RegExp(argument));
      assert.match(hint, new RegExp(lister));
      assert.doesNotMatch(hint, /project_id|resource iid/);
      assert.equal(appendRecoveryHint(message), `${message}\nNext: ${hint}`);
    });
  }

  it("should name environment_scope in the variable hint", () => {
    assert.match(VARIABLE_NOT_FOUND_HINT, /environment_scope/);
    assert.match(VARIABLE_NOT_FOUND_HINT, /list_project_variables/);
    assert.match(VARIABLE_NOT_FOUND_HINT, /list_group_variables/);
  });

  it("should name list_group_wiki_pages in the wiki hint", () => {
    assert.match(WIKI_PAGE_NOT_FOUND_HINT, /list_group_wiki_pages/);
  });

  it("should leave a message that already has a Next line unchanged", () => {
    const message = `GitLab API error: 404 Not Found\n{"message":"404 Label Not Found"}\nNext: ${LABEL_NOT_FOUND_HINT}`;

    assert.equal(appendRecoveryHint(message), message);
  });
});
