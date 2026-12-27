import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

type GitLabHosts = typeof import("../../auth/gitlab-hosts.js");

describe("When a host is checked against the declared GitLab hosts", () => {
  let hosts: GitLabHosts;

  before(async () => {
    process.env.GITLAB_API_URL = "https://gitlab.example.com/api/v4";
    process.env.GITLAB_ALLOWED_HOSTS = "gitlab.internal:8443, ,ftp://files.example.com";
    hosts = await import("../../auth/gitlab-hosts.js");
  });

  it("should resolve a declared host to its configured API URL", () => {
    assert.equal(
      hosts.resolveTrustedGitLabApiUrl("https://gitlab.example.com"),
      "https://gitlab.example.com/api/v4"
    );
    assert.equal(
      hosts.resolveTrustedGitLabApiUrl("http://gitlab.internal:8443/api/v4"),
      "https://gitlab.internal:8443/api/v4"
    );
  });

  it("should refuse an undeclared host and a declared host on another port", () => {
    for (const url of ["https://evil.example.com", "https://gitlab.internal"]) {
      assert.throws(() => hosts.resolveTrustedGitLabApiUrl(url), /host is not allowed/);
    }
  });

  it("should trust redirects only to declared hosts, port included", () => {
    assert.equal(hosts.isTrustedGitLabRedirectHost("gitlab.internal:8443"), true);
    assert.equal(hosts.isTrustedGitLabRedirectHost("gitlab.internal"), false);
    assert.equal(hosts.isTrustedGitLabRedirectHost("files.example.com"), false);
  });
});
